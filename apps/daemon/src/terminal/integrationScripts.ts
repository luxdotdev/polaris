import {
  SHELL_BUFFER_KIND,
  SHELL_BUFFER_OSC,
  SHELL_PROMPT_MARKS,
  SHELL_PROMPT_OSC,
} from "@polaris/protocol";

const mark = (name: keyof typeof SHELL_PROMPT_MARKS) =>
  String.raw`\033]${SHELL_PROMPT_OSC};${SHELL_PROMPT_MARKS[name]}`;

const a = mark("promptStart");

const b = mark("inputStart");

const c = mark("commandStart");

const d = mark("commandEnd");

const report = String.raw`\033]${SHELL_BUFFER_OSC};${SHELL_BUFFER_KIND};%s;%s\007`;

// These are static programs. Startup paths reach the shells as argv or quoted environment data.
// Escape TypeScript's ${ in templates using the literal below, not a shell escape.
const expand = "${";

const zshRestore = String.raw`if [[ -v _polaris_user_zdotdir ]]; then
  ZDOTDIR=$_polaris_user_zdotdir
  if [[ $_polaris_user_zdotdir_type == *export* ]]; then
    export ZDOTDIR
  else
    typeset +x ZDOTDIR
  fi
else
  unset ZDOTDIR
fi
`;

const zshRc = (name: ".zshenv" | ".zprofile" | ".zshrc" | ".zlogin") => String.raw`${
  name === ".zshenv"
    ? String.raw`_polaris_shim=$ZDOTDIR
if [[ -v POLARIS_ZSH_ZDOTDIR ]]; then
  _polaris_user_zdotdir=$POLARIS_ZSH_ZDOTDIR
  _polaris_user_zdotdir_type=export
fi
unset POLARIS_ZSH_ZDOTDIR
`
    : ""
}${zshRestore}
if [[ -r "${expand}ZDOTDIR-$HOME}/${name}" ]]; then
  builtin source "${expand}ZDOTDIR-$HOME}/${name}"
fi
${
  name === ".zshrc"
    ? String.raw`builtin source "$_polaris_shim/zsh-hooks"
`
    : ""
}
${
  name === ".zlogin"
    ? String.raw`unset _polaris_shim _polaris_user_zdotdir _polaris_user_zdotdir_type
`
    : String.raw`if [[ -o rcs && -o login ]]; then
  _polaris_user_zdotdir_type=${expand}(t)ZDOTDIR}
  if [[ -v ZDOTDIR ]]; then
    _polaris_user_zdotdir=$ZDOTDIR
  else
    unset _polaris_user_zdotdir
  fi
  export ZDOTDIR=$_polaris_shim
else
  unset _polaris_shim _polaris_user_zdotdir _polaris_user_zdotdir_type
fi
`
}`;

const zshHooks = String.raw`# ADR 0143
_polaris_preexec() {
  _polaris_running=1
  builtin printf '${c}\007'
}
_polaris_precmd() {
  local code=$?
  if [[ -n ${expand}_polaris_running-} ]]; then
    builtin printf '${d};%s\007' "$code"
    unset _polaris_running
  fi
  unset _polaris_last_buffer _polaris_last_cursor
  local left=$'%{${a}\007%}' right=$'%{${b}\007%}'
  if [[ ${expand}(t)PROMPT} != *readonly* ]]; then
    PROMPT=${expand}${expand}PROMPT#"$left"}%"$right"}
    if [[ -o promptpercent ]]; then
      PROMPT=$left$PROMPT$right
    fi
  fi
  return 0
}
_polaris_redraw() {
  [[ $CONTEXT == start ]] || return 0
  [[ $BUFFER != "${expand}_polaris_last_buffer-}" || $CURSOR != "${expand}_polaris_last_cursor-}" ]] || return 0
  _polaris_last_buffer=$BUFFER _polaris_last_cursor=$CURSOR
  local encoded
  encoded=$(builtin printf %s "$BUFFER" | "$_polaris_base64" | /usr/bin/tr -d '\n') || return 0
  builtin printf '${report}' "$CURSOR" "$encoded"
}
autoload -Uz add-zsh-hook add-zle-hook-widget
add-zsh-hook precmd _polaris_precmd
add-zsh-hook preexec _polaris_preexec
for _polaris_base64 in /usr/bin/base64 /bin/base64; do
  if [[ -x $_polaris_base64 ]]; then
    add-zle-hook-widget line-pre-redraw _polaris_redraw
    break
  fi
done
`;

const bash = String.raw`# ADR 0143: Bash ignores --rcfile in a login shell; read its profile sequence here.
if [[ -r /etc/profile ]]; then builtin source /etc/profile; fi
for _polaris_profile in ~/.bash_profile ~/.bash_login ~/.profile; do
  if [[ -f $_polaris_profile && -r $_polaris_profile ]]; then
    builtin source "$_polaris_profile"
    break
  fi
done
unset _polaris_profile

_polaris_preexec() {
  _polaris_running=1
  builtin printf '${c}\007'
}
_polaris_debug() {
  if [[ ${expand}_polaris_armed-} == 1 && $BASH_COMMAND != _polaris_before_prompt\ * ]]; then
    _polaris_armed=0
    _polaris_preexec
  fi
  return 0
}
_polaris_before_prompt() {
  _polaris_armed=0
  return "$1"
}
_polaris_prompt() {
  local left='\[\e]${SHELL_PROMPT_OSC};${SHELL_PROMPT_MARKS.promptStart}\a\]' right='\[\e]${SHELL_PROMPT_OSC};${SHELL_PROMPT_MARKS.inputStart}\a\]'
  if [[ -n ${expand}_polaris_running-} || ${expand}_polaris_static_ps0-} == 1 ]]; then
    builtin printf '${d}\007'
    unset _polaris_running
  fi
  if [[ ${expand}_polaris_modern-} == 1 ]]; then
    _polaris_ps0
  fi
  PS1=${expand}PS1-}
  PS1=$left${expand}PS1#"$left"}
  PS1=${expand}PS1%"$right"}$right
  _polaris_armed=1
}

_polaris_ps0() {
  local start=$'${c}\007' with_state
  with_state='${expand}_polaris_running:='$start'}'
  PS0=${expand}PS0-}
  PS0=${expand}PS0%"$with_state"}
  PS0=${expand}PS0%"$start"}
  if shopt -q promptvars || shopt -oq posix; then
    PS0+=$with_state
    _polaris_static_ps0=0
  else
    PS0+=$start
    _polaris_static_ps0=1
  fi
}

if declare -F __bp_install >/dev/null && declare -p preexec_functions precmd_functions >/dev/null 2>&1; then
  # bash-preexec needs its own last PROMPT_COMMAND entry to stay last.
  preexec_functions+=(_polaris_preexec)
  precmd_functions+=(_polaris_prompt)
elif (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then
  _polaris_modern=1
  if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a '* ]]; then
    PROMPT_COMMAND+=(_polaris_prompt)
  else
    PROMPT_COMMAND="${expand}PROMPT_COMMAND-}"$'\n''_polaris_prompt'
  fi
else
  if [[ -z $(trap -p DEBUG) ]]; then
    trap '_polaris_debug' DEBUG
    PROMPT_COMMAND='_polaris_before_prompt "$?"'$'\n'"${expand}PROMPT_COMMAND-}"
  fi
  PROMPT_COMMAND="${expand}PROMPT_COMMAND-}"$'\n''_polaris_prompt'
fi
`;

const fish = String.raw`# ADR 0143
function _polaris_fish_a --on-event fish_prompt
    printf '${a}\007'
end

function _polaris_fish_c --on-event fish_preexec
    set -e _polaris_fish_editing
    printf '${c}\007'
end

function _polaris_fish_d --on-event fish_postexec
    printf '${d};%s\007' $status
end

function _polaris_fish_report
    # A nested reader, for example read -s, is not the command prompt.
    set -q _polaris_fish_editing; or return 0
    set -l cursor (commandline --cursor)
    set -l raw (commandline --current-buffer | string collect -N)
    string match -rq '(?s)\A(?<buffer>.*)\n\z' -- "$raw"; or return 0
    set -l encoded (printf %s "$buffer" | $_polaris_fish_base64 | string join '')
    printf '${report}' "$cursor" "$encoded"
end

function _polaris_fish_bind --argument-names mode key action
    # Only augment the known stock binding, never a user's binding or a custom preset.
    if bind --user --silent --mode $mode -- "$key" >/dev/null
        return
    end
    set -l stock (bind --preset --silent --mode $mode -- "$key")
    set -l escaped (string escape -- "$key")
    set -l prefix 'bind --preset '
    if test "$mode" != default
        set prefix "$prefix-M $mode "
    end
    if test "$stock" != "$prefix$escaped $action"
        return
    end
    bind --preset --mode $mode -- "$key" $action _polaris_fish_report
end

for candidate in /usr/bin/base64 /bin/base64
    if test -x "$candidate"
        set -g _polaris_fish_base64 $candidate
        break
    end
end

if functions -c fish_prompt _polaris_fish_user_prompt
    function fish_prompt
        _polaris_fish_user_prompt
        printf '${b}\007'
        set -g _polaris_fish_editing 1
    end
end

function _polaris_fish_bind_defaults --on-event fish_prompt
    functions -e _polaris_fish_bind_defaults
    # Fish before 4.0 cannot mix an input function with a shell callback in a binding.
    if not set -q _polaris_fish_base64; or string match -rq '^[1-3]\.' -- $version
        return
    end
    for mode in default insert
        _polaris_fish_bind $mode '' self-insert
        _polaris_fish_bind $mode backspace backward-delete-char
        _polaris_fish_bind $mode delete delete-char
        _polaris_fish_bind $mode left backward-char
        _polaris_fish_bind $mode right forward-char
        _polaris_fish_bind $mode ctrl-u backward-kill-line
        _polaris_fish_bind $mode tab complete
    end
end
`;

export const integrationScripts = {
  ".zshenv": zshRc(".zshenv"),
  ".zprofile": zshRc(".zprofile"),
  ".zshrc": zshRc(".zshrc"),
  ".zlogin": zshRc(".zlogin"),
  "zsh-hooks": zshHooks,
  "bash-rc": bash,
  "fish-init": fish,
};
