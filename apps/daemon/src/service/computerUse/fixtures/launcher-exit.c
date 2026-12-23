#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/event.h>
#include <sys/wait.h>

static pid_t fixture_waitpid(pid_t pid, int *status, int options);
static int fixture_kevent(int queue, const struct kevent *changes, int change_count,
                          struct kevent *events, int event_count, const struct timespec *timeout);

#define waitpid fixture_waitpid
#define kevent(...) fixture_kevent(__VA_ARGS__)
#define main launcher_main
#include "../launcher.c"
#undef main
#undef kevent
#undef waitpid

static bool exits_during_registration;
static bool exit_delivered;
static bool interrupted_wait;

/* The child isn't yet waitable after NOTE_EXIT or ESRCH; only a blocking wait can reap it. */
static pid_t fixture_waitpid(pid_t pid, int *status, int options) {
  if (options == WNOHANG) return 0;
  if (!exit_delivered || options != 0) exit(21);
  if (!interrupted_wait) {
    interrupted_wait = true;
    errno = EINTR;
    return -1;
  }
  *status = 7 << 8;
  return pid;
}

static int fixture_kevent(int queue, const struct kevent *changes, int change_count,
                          struct kevent *events, int event_count, const struct timespec *timeout) {
  (void)queue;
  (void)changes;
  (void)timeout;
  if (change_count > 0 && event_count == 0) {
    if (!exits_during_registration) return 0;
    exit_delivered = true;
    errno = ESRCH;
    return -1;
  }
  if (exit_delivered || events == NULL || event_count != 1) {
    fprintf(stderr, "supervisor waited for an event after the child started exiting\n");
    exit(22);
  }
  EV_SET(events, 42, EVFILT_PROC, 0, NOTE_EXIT, 0, NULL);
  exit_delivered = true;
  return 1;
}

int main(int argc, char **argv) {
  if (argc != 2) return 24;
  if (strcmp(argv[1], "registration") == 0) exits_during_registration = true;
  else if (strcmp(argv[1], "notification") != 0) return 24;

  int code = supervise(42, 0);
  if (code != 7 || !interrupted_wait) return 23;
  return 0;
}
