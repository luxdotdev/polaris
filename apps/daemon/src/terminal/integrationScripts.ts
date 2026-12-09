import {
  SHELL_BUFFER_KIND,
  SHELL_BUFFER_OSC,
  SHELL_CWD_OSC,
  SHELL_NONCE_FIELD,
  SHELL_PROMPT_MARKS,
  SHELL_PROMPT_OSC,
} from "@polaris/protocol";

const mark = (name: keyof typeof SHELL_PROMPT_MARKS) =>
  String.raw`\033]${SHELL_PROMPT_OSC};${SHELL_PROMPT_MARKS[name]}`;

const a = mark("promptStart");

const b = mark("inputStart");

const c = mark("commandStart");

const d = mark("commandEnd");

export const SHELL_NONCE_ENV = "POLARIS_SHELL_INTEGRATION_NONCE";

const nonceField = `${SHELL_NONCE_FIELD}%s`;

const report = String.raw`\033]${SHELL_BUFFER_OSC};${SHELL_BUFFER_KIND};%s;%s${nonceField}\007`;

// These are static programs. Startup paths reach the shells as argv or quoted environment data.
// Escape TypeScript's ${ in templates using the literal below, not a shell escape.
const expand = "${";

const cwd = String.raw`\033]${SHELL_CWD_OSC};file://%s${nonceField}\007`;

const printCwd = String.raw`_polaris_cwd() {
  [[ ${expand}PWD-} == /* ]] || return 0
  local LC_ALL=C 2>/dev/null || return 0
  local raw="$1$PWD" host_bytes=${expand}#1} i byte hex escaped=''
  for ((i=0; i < ${expand}#raw}; i++)); do
    byte=${expand}raw:$i:1}
    if [[ $byte == [a-zA-Z0-9._~-] || ( $byte == / && $i -ge $host_bytes ) ]]; then
      escaped+=$byte
    else
      # Bash 3.2 sign-extends non-ASCII bytes; take only the low byte.
      builtin printf -v hex '%02X' "'$byte" || return 0
      escaped+=%${expand}hex: -2}
    fi
  done
  builtin printf '${cwd}' "$escaped" "$_polaris_nonce"
}
`;

const zsh = String.raw`# ADR 0143: redirect only .zshenv; zsh must find the remaining rc files itself.
typeset _polaris_nonce=$${SHELL_NONCE_ENV}
typeset +x _polaris_nonce
unset ${SHELL_NONCE_ENV}
if [[ -v POLARIS_ZSH_ZDOTDIR ]]; then
  export ZDOTDIR=$POLARIS_ZSH_ZDOTDIR
else
  unset ZDOTDIR
fi
unset POLARIS_ZSH_ZDOTDIR
if [[ -r "${expand}ZDOTDIR-$HOME}/.zshenv" ]]; then
  builtin source "${expand}ZDOTDIR-$HOME}/.zshenv"
fi

if [[ ! -o rcs || ! -o interactive ]]; then return 0; fi

${printCwd}
_polaris_wrap_prompt() {
  local left=$'%{${a}${SHELL_NONCE_FIELD}'$_polaris_nonce$'\007%}' right=$'%{${b}${SHELL_NONCE_FIELD}'$_polaris_nonce$'\007%}'
  [[ -o promptpercent && ${expand}(t)PROMPT} != *readonly* ]] || return 1
  [[ $PROMPT != "$left"*"$right" ]] || return 1
  PROMPT=$left${expand}${expand}PROMPT#"$left"}%"$right"}$right
  typeset +x PROMPT
}
_polaris_line_init() {
  [[ $CONTEXT == start ]] || return 0
  # A later precmd hook can replace PS1 on the first prompt.
  if _polaris_wrap_prompt; then zle reset-prompt; fi
}

_polaris_preexec() {
  _polaris_running=1
  builtin printf '${c}${nonceField}\007' "$_polaris_nonce"
}
_polaris_precmd() {
  local code=$?
  if [[ -n ${expand}_polaris_running-} ]]; then
    builtin printf '${d};%s${nonceField}\007' "$code" "$_polaris_nonce"
    unset _polaris_running
  fi
  unset _polaris_last_buffer _polaris_last_cursor
  _polaris_cwd "${expand}HOST-}"
  _polaris_wrap_prompt || :
}
_polaris_redraw() {
  [[ $CONTEXT == start ]] || return 0
  [[ $BUFFER != "${expand}_polaris_last_buffer-}" || $CURSOR != "${expand}_polaris_last_cursor-}" ]] || return 0
  _polaris_last_buffer=$BUFFER _polaris_last_cursor=$CURSOR
  local encoded
  encoded=$(builtin printf %s "$BUFFER" | "$_polaris_base64" | /usr/bin/tr -d '\n') || return 0
  builtin printf '${report}' "$CURSOR" "$encoded" "$_polaris_nonce"
}
_polaris_first_prompt() {
  add-zsh-hook -d precmd _polaris_first_prompt
  # Register after the user and system rc files have populated their hook lists.
  add-zsh-hook precmd _polaris_precmd
  add-zsh-hook preexec _polaris_preexec
  autoload -Uz add-zle-hook-widget
  add-zle-hook-widget line-init _polaris_line_init
  for _polaris_base64 in /usr/bin/base64 /bin/base64; do
    if [[ -x $_polaris_base64 ]]; then
      add-zle-hook-widget line-pre-redraw _polaris_redraw
      break
    fi
  done
  _polaris_precmd
}
autoload -Uz add-zsh-hook
add-zsh-hook precmd _polaris_first_prompt
`;

const bash = String.raw`# ADR 0143: Bash calls this once, from PROMPT_COMMAND in a real login shell.
_polaris_nonce=$${SHELL_NONCE_ENV}
export -n _polaris_nonce
unset ${SHELL_NONCE_ENV}
if [[ -n ${expand}POLARIS_BASH_PROMPT_COMMAND+x} ]]; then
  export PROMPT_COMMAND=$POLARIS_BASH_PROMPT_COMMAND
else
  unset PROMPT_COMMAND
fi
if [[ -n ${expand}POLARIS_BASH_HISTFILE+x} ]]; then
  export HISTFILE=$POLARIS_BASH_HISTFILE
else
  unset HISTFILE
  HISTFILE=~/.bash_history
fi
unset POLARIS_BASH_INIT POLARIS_BASH_PROMPT_COMMAND POLARIS_BASH_HISTFILE
if [[ -r /etc/profile ]]; then builtin source /etc/profile; fi
for _polaris_profile in ~/.bash_profile ~/.bash_login ~/.profile; do
  if [[ -f $_polaris_profile && -r $_polaris_profile ]]; then
    builtin source "$_polaris_profile"
    break
  fi
done
unset _polaris_profile
# Bash already attempted to load the empty launch HISTFILE before the first prompt.
if [[ -n ${expand}HISTFILE-} && -r $HISTFILE ]]; then builtin history -r "$HISTFILE"; fi

${printCwd}
_polaris_preexec() {
  _polaris_running=1
  builtin printf '${c}${nonceField}\007' "$_polaris_nonce"
}
_polaris_debug() {
  if [[ -z ${expand}_polaris_bootstrapping-} && ${expand}_polaris_armed-} == 1 && $BASH_COMMAND != _polaris_before_prompt\ * ]]; then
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
  local left='\[\e]${SHELL_PROMPT_OSC};${SHELL_PROMPT_MARKS.promptStart}${SHELL_NONCE_FIELD}'$_polaris_nonce'\a\]' right='\[\e]${SHELL_PROMPT_OSC};${SHELL_PROMPT_MARKS.inputStart}${SHELL_NONCE_FIELD}'$_polaris_nonce'\a\]'
  if [[ -n ${expand}_polaris_running-} || ${expand}_polaris_static_ps0-} == 1 ]]; then
    builtin printf '${d}${nonceField}\007' "$_polaris_nonce"
    unset _polaris_running
  fi
  if [[ ${expand}_polaris_modern-} == 1 ]]; then
    _polaris_ps0
  fi
  PS1=${expand}PS1-}
  PS1=$left${expand}PS1#"$left"}
  PS1=${expand}PS1%"$right"}$right
  export -n PS0 PS1
  _polaris_cwd "${expand}HOSTNAME-}"
  _polaris_armed=1
}

_polaris_ps0() {
  local start=$'${c}${SHELL_NONCE_FIELD}'$_polaris_nonce$'\007' with_state
  with_state=$'\033]${SHELL_PROMPT_OSC};''${expand}_polaris_running:=${SHELL_PROMPT_MARKS.commandStart}}${SHELL_NONCE_FIELD}'$_polaris_nonce$'\007'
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
  if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) =~ ^declare[[:space:]]-[^[:space:]]*a[^[:space:]]*[[:space:]] ]]; then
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

# Bash selected the bootstrap before reading the prompt entries; run them for this first prompt.
_polaris_bootstrapping=1
for _polaris_entry in "${expand}PROMPT_COMMAND[@]}"; do
  if [[ -n $_polaris_entry ]]; then builtin eval "$_polaris_entry"; fi
done
unset _polaris_entry _polaris_bootstrapping
`;

const fish = String.raw`# ADR 0143
set -l nonce_file "$POLARIS_FISH_NONCE_FILE"
set -e POLARIS_FISH_NONCE_FILE
set --global --unexport _polaris_nonce (builtin string collect < "$nonce_file")
/bin/rm -f -- "$nonce_file"
builtin string match --quiet --regex '^[0-9a-f]{32}$' -- "$_polaris_nonce"; or return
function _polaris_fish_a --on-event fish_prompt
    if builtin string match --quiet '/*' -- "$PWD"
        set -l host (builtin string escape --style=url -- "$hostname" | builtin string replace --all -- / %2F)
        set -l path (builtin string escape --style=url -- "$PWD")
        builtin printf '${cwd}' "$host$path" "$_polaris_nonce"
    end
    builtin printf '${a}${nonceField}\007' "$_polaris_nonce"
end

function _polaris_fish_c --on-event fish_preexec
    builtin printf '${c}${nonceField}\007' "$_polaris_nonce"
end

function _polaris_fish_d --on-event fish_postexec
    builtin printf '${d};%s${nonceField}\007' $status "$_polaris_nonce"
end

if functions -c fish_prompt _polaris_fish_user_prompt
    function fish_prompt
        _polaris_fish_user_prompt
        builtin printf '${b}${nonceField}\007' "$_polaris_nonce"
    end
end
`;

export const integrationScripts = {
  ".zshenv": zsh,
  "bash-rc": bash,
  "fish-init": fish,
};
