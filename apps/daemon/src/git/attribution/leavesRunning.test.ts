import { expect, test } from "bun:test";
import { leavesRunning } from "./leavesRunning.ts";

test.each([
  "(sleep 5; echo late > src/plums.ts) &",
  "make watch & echo started",
  "make > log 2>&1 &",
  "a&b",
  "cd app && bun dev &",
  "nohup make",
  "timeout 60 nohup make",
  "/usr/bin/setsid make",
  "make; disown",
  "echo 'make' | at now + 1 minute",
  "at now < job.sh",
  "tmux new-session -d 'make'",
  "sudo screen -dmS build make",
  "FOO=1 BAR=2 tmux new -d make",
  "if true; then tmux new -d make; fi",
  "cd app && \\\n  tmux new -d make",
  "coproc make",
  "bash -lc '(sleep 5; make) &'",
  'sh -c "nohup make"',
  'eval "make &"',
  'echo "$(make & echo ok)"',
  "# don't wait\n(sleep 5; make) &\n# can't",
  "Start-Process make",
])("%p can leave something running", (command) => {
  expect(leavesRunning(command)).toBe(true);
});

test.each([
  "bun test",
  "make && make install || echo no",
  "make 2>&1 | tee log",
  "make &> log",
  "make &>> log",
  "make >& log",
  "make |& tee log",
  "exec 3<&0",
  "echo 'a & b'",
  'git commit -m "pears & plums; at last"',
  "curl 'http://localhost/?a=1&b=2'",
  "echo a \\& b",
  "make # then run it &",
  "bun test screen at batch",
  "bun test src/tmux.test.ts",
  "cat nohup.out",
  "bash -c 'bun test && echo ok'",
  "",
])("%p ends with itself", (command) => {
  expect(leavesRunning(command)).toBe(false);
});
