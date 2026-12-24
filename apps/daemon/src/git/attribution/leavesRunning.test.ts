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
  "sudo -u build tmux new -d make",
  "if ! tmux new -d make; then echo no; fi",
  "timeout -k 5 60 screen -dmS build make",
  "~/bin/tmux new -d make",
  "su build -c 'make &'",
  "python3 <<EOF\nprint(\"don't\")\nEOF\n(sleep 5; make) &\necho 'started'",
  "bash <<'EOF'\nmake &\nEOF",
  "bash>log <<'EOF'\nmake &\nEOF",
  "cat <<'EOF' | \\\n  bash\nmake &\nEOF",
  "cat <<'EOF' |\nmake &\nEOF\nbash",
  "cat > run.sh <<'EOF'\nmake &\nEOF\nbash run.sh",
  "cat <<EOF\n$(make >/dev/null & echo ok)\nEOF",
  "echo '<<EOF'\nmake &\nEOF",
  "echo $((1<<N))\nmake &\nN",
  "echo $'it\\'s' ; make & echo 'ok'",
  "echo don't; make &",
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
  "sudo -u build make at screen",
  "python3 <<EOF\nprint(1 & 2)\nEOF",
  "git commit -m \"$(cat <<'EOF'\nPears & plums, don't ask\nEOF\n)\"",
  "cat > notes.md <<'EOF'\nPears & `plums`\nEOF",
  "bash -c 'bun test && echo ok'",
  "",
])("%p ends with itself", (command) => {
  expect(leavesRunning(command)).toBe(false);
});

test("commands nested deeper than anyone writes count as leaving something running", () => {
  const nested = (depth: number) =>
    Array.from({ length: depth }).reduce<string>(
      (inner, _, at) => `bash <<E${at}\n$(true)\n${inner}\nE${at}`,
      "make"
    );

  expect(leavesRunning(nested(4))).toBe(false);
  expect(leavesRunning(nested(12))).toBe(true);
});
