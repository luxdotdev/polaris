import {
  SHELL_ACCEPT_KIND,
  SHELL_ACCEPT_MAX_TEXT_BYTES,
  SHELL_ACCEPT_VERSION,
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

/** Names the one-time file holding the nonce, which the shell reads and removes (ADR 0144). */
export const SHELL_NONCE_FILE_ENV = "POLARIS_SHELL_NONCE_FILE";

/** For zsh and Bash, into the `_polaris_nonce` each declares unexported first. */
const takeNonce = String.raw`IFS= builtin read -r _polaris_nonce < "$${SHELL_NONCE_FILE_ENV}"
/bin/rm -f -- "$${SHELL_NONCE_FILE_ENV}"
unset ${SHELL_NONCE_FILE_ENV}`;

const nonceField = `${SHELL_NONCE_FIELD}%s`;

const report = String.raw`\033]${SHELL_BUFFER_OSC};${SHELL_BUFFER_KIND};%s;%s${nonceField}\007`;

const acceptAnnounce = String.raw`\033]${SHELL_BUFFER_OSC};${SHELL_ACCEPT_KIND};${SHELL_ACCEPT_VERSION}${nonceField}\007`;

const acceptMaxBody = 40 + SHELL_ACCEPT_MAX_TEXT_BYTES * 2;

const acceptDrainCap = 8192;

/** Seconds a request's next byte may take: it was sent whole, so only the link is slow. */
const acceptWait = "2";

/** Seconds of silence that end the rest of a spoiled request. */
const acceptQuiet = "0.25";

const fishAbortHex = Array.from({ length: 127 }, (_, index) => index + 1)
  .filter((code) => !(code >= 0x30 && code <= 0x3f) && code !== 0x5f)
  .map((code) => code.toString(16).padStart(2, "0"))
  .join(" ");

const acceptVersionHex = SHELL_ACCEPT_VERSION.toString(16).padStart(2, "0");

const utf8Cont = "[89ab][0-9a-f]";

const acceptUtf8Regex = `^([2-6][0-9a-f]|7[0-9a-e]|c2[ab][0-9a-f]|(c[3-9a-f]|d[0-9a-f])${utf8Cont}|e0[ab][0-9a-f]${utf8Cont}|e[13-9abcef]${utf8Cont}${utf8Cont}|e2(80([89b][0-9a-f]|a[0-7a-f])|(8[1-9a-f]|[9ab][0-9a-f])${utf8Cont})|ed[89][0-9a-f]${utf8Cont}|f0[9ab][0-9a-f]${utf8Cont}${utf8Cont}|f[1-3]${utf8Cont}${utf8Cont}${utf8Cont}|f48[0-9a-f]${utf8Cont}${utf8Cont})+$`;

// These are static programs. Startup paths reach the shells as argv or quoted environment data.
// Escape TypeScript's ${ in templates using the literal below, not a shell escape.
const expand = "${";

const cwd = String.raw`\033]${SHELL_CWD_OSC};file://%s${nonceField}\007`;

const acceptHex = String.raw`_polaris_accept_hex() {
  local LC_ALL=C 2>/dev/null || return 1
  local h=$2 re='${acceptUtf8Regex}'
  [[ $h =~ $re ]] || return 1
  local esc='' i
  for ((i=0; i < ${expand}#h}; i+=2)); do
    esc+="\\x${expand}h:$i:2}"
  done
  builtin printf -v "$1" '%b' "$esc"
}
`;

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

const zsh = String.raw`# ADR 0144: redirect only .zshenv; zsh must find the remaining rc files itself.
typeset +x _polaris_nonce=
${takeNonce}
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
${acceptHex}
_polaris_accept() {
  emulate -L zsh
  local MATCH MBEGIN MEND
  local -a match mbegin mend
  local body='' ch='' done=0 bad=0 drained=0 wait=${acceptWait}
  while IFS= builtin read -r -k 1 -t $wait ch; do
    case $ch in
      _)
        done=1
        break
        ;;
      0|1|2|3|4|5|6|7|8|9|:|';'|'<'|'='|'>'|'?')
        if (( !bad && ${expand}#body} < ${acceptMaxBody} )); then
          body+=$ch
          continue
        fi
        bad=1
        ;;
      $'\r'|$'\n'|$'\003'|$'\033')
        return 0
        ;;
      ''|[[:cntrl:]])
        # A stray byte: swallow the rest too, or its nonce would be typed on the line (V-170).
        bad=1 wait=${acceptQuiet}
        ;;
      *)
        return 0
        ;;
    esac
    (( ++drained > ${acceptDrainCap} )) && break
  done
  (( done && !bad )) || return 0
  [[ $CONTEXT == start ]] || return 0
  local len=${expand}#body}
  (( len >= 44 && len <= ${acceptMaxBody} && len % 2 == 0 )) || return 0
  local hex=${expand}body//:/a}
  hex=${expand}hex//;/b}
  hex=${expand}hex//</c}
  hex=${expand}hex//=/d}
  hex=${expand}hex//>/e}
  hex=${expand}hex//\?/f}
  (( ${expand}#_polaris_nonce} == 32 )) && [[ ${expand}_polaris_nonce-} != *[^0123456789abcdef]* ]] || return 0
  [[ ${expand}hex:0:2} == '${acceptVersionHex}' ]] || return 0
  local flags=${expand}hex:2:2} sep=0
  if [[ $flags == 01 ]]; then
    sep=1
  elif [[ $flags != 00 ]]; then
    return 0
  fi
  [[ ${expand}hex:4:32} == "$_polaris_nonce" ]] || return 0
  local exp_bytes=$(( 16#${expand}hex:36:4} ))
  local exp_chars=$(( exp_bytes * 2 ))
  (( exp_bytes > 0 && 40 + exp_chars < len )) || return 0
  local off=$(( 40 + exp_chars ))
  local expected='' replacement=''
  _polaris_accept_hex expected "${expand}hex:40:$exp_chars}" || return 0
  _polaris_accept_hex replacement "${expand}hex:$off}" || return 0
  local blen=${expand}#LBUFFER} elen=${expand}#expected}
  (( blen >= elen )) || return 0
  local cut=$(( blen - elen ))
  [[ ${expand}LBUFFER:$cut} == "$expected" ]] || return 0
  LBUFFER="${expand}LBUFFER:0:$cut}${expand}replacement}"
  if (( sep )); then
    LBUFFER+=' '
    if [[ $RBUFFER == ' '* ]]; then
      RBUFFER=${expand}RBUFFER:1}
    fi
  fi
  # zsh-autosuggestions never wraps an underscore widget: its grey text would stay stale.
  if (( ${expand}+widgets[autosuggest-fetch]} && ! ${expand}+_ZSH_AUTOSUGGEST_DISABLED} )); then
    zle autosuggest-clear
    zle autosuggest-fetch
  fi
  return 0
}
_polaris_accept_bind() {
  emulate -L zsh
  _polaris_accept_ok=0
  typeset +x _polaris_accept_ok
  zle -N _polaris_accept 2>/dev/null || return 1
  local -a keymaps
  local km cur
  for km in ${expand}(f)"$(builtin bindkey -l 2>/dev/null)"}; do
    [[ $km == .safe || -z $km ]] && continue
    cur=$(builtin bindkey -M "$km" -- $'\033[=6973;' 2>/dev/null) || return 1
    if [[ $cur != *' undefined-key' && $cur != *' _polaris_accept' ]]; then
      return 1
    fi
    keymaps+=("$km")
  done
  (( ${expand}#keymaps} > 0 )) || return 1
  for km in "${expand}keymaps[@]}"; do
    builtin bindkey -M "$km" -- $'\033[=6973;' _polaris_accept 2>/dev/null || return 1
  done
  _polaris_accept_ok=1
  return 0
}
_polaris_wrap_prompt() {
  local left=$'%{${a}${SHELL_NONCE_FIELD}'$_polaris_nonce$'\007%}' right=$'%{${b}${SHELL_NONCE_FIELD}'$_polaris_nonce$'\007%}'
  typeset +x PROMPT PS1 prompt 2>/dev/null || :
  [[ -o promptpercent && ${expand}(t)PROMPT} != *readonly* ]] || return 1
  [[ $PROMPT != "$left"*"$right" ]] || return 1
  PROMPT=$left${expand}${expand}PROMPT#"$left"}%"$right"}$right
  typeset +x PROMPT PS1 prompt 2>/dev/null || :
}
_polaris_line_init() {
  [[ $CONTEXT == start ]] || return 0
  # A later precmd hook can replace PS1 on the first prompt.
  if _polaris_wrap_prompt; then zle reset-prompt; fi
}

_polaris_preexec() {
  typeset +x PROMPT PS1 prompt 2>/dev/null || :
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
  if [[ ${expand}_polaris_accept_ok-} == 1 ]]; then
    builtin printf '${acceptAnnounce}' "$_polaris_nonce"
  fi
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
  _polaris_accept_bind || :
  _polaris_precmd
}
autoload -Uz add-zsh-hook
add-zsh-hook precmd _polaris_first_prompt
`;

const bash = String.raw`# ADR 0144: Bash calls this once, from PROMPT_COMMAND in a real login shell.
_polaris_nonce=
export -n _polaris_nonce
${takeNonce}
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
${acceptHex}
_polaris_accept_apply() {
  if (( BASH_VERSINFO[0] == 4 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] == 0) )); then
    local LC_ALL=C 2>/dev/null || return 0
  fi
  local line=${expand}READLINE_LINE-} pt=${expand}READLINE_POINT-}
  [[ $pt =~ ^[0-9]+$ ]] && (( pt <= ${expand}#line} )) || return 0
  local before=${expand}line:0:pt} after=${expand}line:pt}
  local blen=${expand}#before} elen=${expand}#1}
  (( blen >= elen )) || return 0
  builtin test "x${expand}before:blen-elen}" = "x$1" || return 0
  before="${expand}before:0:blen-elen}$2"
  if (( $3 )); then
    before+=' '
    if [[ $after == ' '* ]]; then
      after=${expand}after:1}
    fi
  fi
  READLINE_LINE="$before$after"
  READLINE_POINT=${expand}#before}
}
_polaris_accept_run() {
  local body='' ch='' done=0 bad=0 drained=0 wait=${acceptWait}
  while IFS= builtin read -r -s -d '' -n 1 -t $wait ch; do
    case $ch in
      _)
        done=1
        break
        ;;
      0|1|2|3|4|5|6|7|8|9|:|';'|'<'|'='|'>'|'?')
        if (( !bad && ${expand}#body} < ${acceptMaxBody} )); then
          body+=$ch
          continue
        fi
        bad=1
        ;;
      $'\r'|$'\n'|$'\003'|$'\033')
        return 0
        ;;
      ''|[[:cntrl:]])
        # A stray byte: swallow the rest too, or its nonce would be typed on the line (V-170).
        bad=1 wait=${acceptQuiet}
        ;;
      *)
        return 0
        ;;
    esac
    (( ++drained > ${acceptDrainCap} )) && break
  done
  (( done && !bad )) || return 0
  local len=${expand}#body}
  (( len >= 44 && len <= ${acceptMaxBody} && len % 2 == 0 )) || return 0
  local hex=${expand}body//:/a}
  hex=${expand}hex//;/b}
  hex=${expand}hex//</c}
  hex=${expand}hex//=/d}
  hex=${expand}hex//>/e}
  hex=${expand}hex//\?/f}
  (( ${expand}#_polaris_nonce} == 32 )) && [[ ${expand}_polaris_nonce-} != *[^0123456789abcdef]* ]] || return 0
  builtin test "${expand}hex:0:2}" = '${acceptVersionHex}' || return 0
  local flags=${expand}hex:2:2} sep=0
  if builtin test "$flags" = 01; then
    sep=1
  elif ! builtin test "$flags" = 00; then
    return 0
  fi
  builtin test "${expand}hex:4:32}" = "$_polaris_nonce" || return 0
  local exp_bytes=$(( 16#${expand}hex:36:4} ))
  local exp_chars=$(( exp_bytes * 2 ))
  (( exp_bytes > 0 && 40 + exp_chars < len )) || return 0
  local expected='' replacement=''
  _polaris_accept_hex expected "${expand}hex:40:exp_chars}" || return 0
  _polaris_accept_hex replacement "${expand}hex:40+exp_chars}" || return 0
  _polaris_accept_apply "$expected" "$replacement" "$sep"
}
_polaris_accept() {
  local nocase=0
  if builtin shopt -q nocasematch; then
    nocase=1
    builtin shopt -u nocasematch
  fi
  _polaris_accept_run
  (( nocase )) && builtin shopt -s nocasematch
  return 0
}
_polaris_accept_bind() {
  _polaris_accept_ok=0
  export -n _polaris_accept_ok
  (( BASH_VERSINFO[0] >= 4 )) || return 1
  local nocase=0
  if builtin shopt -q nocasematch; then
    nocase=1
    builtin shopt -u nocasematch
  fi
  local km lines line rc=0
  for km in emacs vi-insert vi-command; do
    lines=$(builtin bind -m "$km" -p 2>/dev/null; builtin bind -m "$km" -s 2>/dev/null)
    if [[ $'\n'"$lines" == *$'\n''"\e[=6973;": '* ]]; then
      rc=1
      break
    fi
    lines=$(builtin bind -m "$km" -X 2>/dev/null) || lines=''
    while IFS= builtin read -r line; do
      if [[ $line == '"\e[=6973;"'* && $line != '"\e[=6973;" "_polaris_accept"' && $line != '"\e[=6973;": "_polaris_accept"' ]]; then
        rc=1
        break 2
      fi
    done <<< "$lines"
  done
  if (( rc == 0 )); then
    for km in emacs vi-insert vi-command; do
      if ! builtin bind -m "$km" -x '"\e[=6973;":_polaris_accept' 2>/dev/null; then
        rc=1
        break
      fi
    done
  fi
  (( nocase )) && builtin shopt -s nocasematch
  if (( rc == 0 )); then
    _polaris_accept_ok=1
    return 0
  fi
  return 1
}
_polaris_preexec() {
  _polaris_running=1
  builtin printf '${c}${nonceField}\007' "$_polaris_nonce"
}
_polaris_debug() {
  _polaris_trap=fired
  if [[ -z ${expand}_polaris_bootstrapping-} && ${expand}_polaris_armed-} == 1 && $BASH_COMMAND != _polaris_before_prompt\ * ]]; then
    _polaris_armed=0
    _polaris_preexec
  fi
  return 0
}
_polaris_before_prompt() {
  _polaris_armed=0
  if [[ -z ${expand}_polaris_bootstrapping-} ]]; then _polaris_trap=idle; fi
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
  if [[ ${expand}_polaris_accept_ok-} == 1 && ${expand}_polaris_trap-} != idle ]]; then
    builtin printf '${acceptAnnounce}' "$_polaris_nonce"
  fi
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
  # Only this trap reports 133;C here, and an accept needs it, so a prompt announces one only
  # once the trap has fired for it; the user's own DEBUG trap leaves accepting off (V-171).
  _polaris_trap=idle
  if [[ -z $(trap -p DEBUG) ]]; then
    trap '_polaris_debug' DEBUG
    _polaris_trap=fired
    PROMPT_COMMAND='_polaris_before_prompt "$?"'$'\n'"${expand}PROMPT_COMMAND-}"
  fi
  PROMPT_COMMAND="${expand}PROMPT_COMMAND-}"$'\n''_polaris_prompt'
fi

# Bash selected the bootstrap before reading the prompt entries; run them for this first prompt.
_polaris_accept_bind || :
_polaris_bootstrapping=1
for _polaris_entry in "${expand}PROMPT_COMMAND[@]}"; do
  if [[ -n $_polaris_entry ]]; then builtin eval "$_polaris_entry"; fi
done
unset _polaris_entry _polaris_bootstrapping
`;

const fish = String.raw`# ADR 0144
set -l nonce_file "$${SHELL_NONCE_FILE_ENV}"
set -e ${SHELL_NONCE_FILE_ENV}
set --global --unexport _polaris_nonce (builtin string collect < "$nonce_file")
/bin/rm -f -- "$nonce_file"
builtin string match --quiet --regex '^[0-9a-f]{32}$' -- "$_polaris_nonce"; or return
set --global --unexport _polaris_accept_ok 0
set --global --unexport _polaris_accept_init 0
set --global --unexport _polaris_accept_kb ''
set --global --unexport _polaris_accept_mode default
set --global --unexport _polaris_accept_body ''
set --global --unexport _polaris_accept_over 0
set --global --unexport _polaris_accept_drained 0

function _polaris_accept_start
    set --global --unexport _polaris_accept_mode $argv[1]
    set --global --unexport _polaris_accept_body ''
    set --global --unexport _polaris_accept_over 0
    set --global --unexport _polaris_accept_drained 0
end

function _polaris_accept_char
    if builtin test "$_polaris_accept_over" = 0
        if builtin test (builtin string length -- "$_polaris_accept_body") -lt ${acceptMaxBody}
            set --global --unexport _polaris_accept_body "$_polaris_accept_body$argv[1]"
        else
            set --global --unexport _polaris_accept_over 1
            set --global --unexport _polaris_accept_drained 1
        end
    else
        set --global --unexport _polaris_accept_drained (builtin math "$_polaris_accept_drained + 1")
        if builtin test "$_polaris_accept_drained" -gt ${acceptDrainCap}
            _polaris_accept_abort
        end
    end
end

function _polaris_accept_abort
    set --global --unexport _polaris_accept_body ''
    set --global --unexport _polaris_accept_over 0
    set --global --unexport _polaris_accept_drained 0
    set -g fish_bind_mode $_polaris_accept_mode
end

function _polaris_accept_join
    if set -q argv[1]
        builtin printf '%s' "$argv[1]"
        if set -q argv[2]
            builtin printf '\n%s' $argv[2..]
        end
    end
end

function _polaris_accept_end
    set -l body "$_polaris_accept_body"
    set -l over "$_polaris_accept_over"
    set --global --unexport _polaris_accept_body ''
    set --global --unexport _polaris_accept_over 0
    set --global --unexport _polaris_accept_drained 0
    set -g fish_bind_mode $_polaris_accept_mode
    builtin test "$over" = 0; or return 0
    set -l len (builtin string length -- "$body")
    builtin test $len -ge 44 -a $len -le ${acceptMaxBody} -a (builtin math "$len % 2") -eq 0; or return 0
    builtin string match --quiet --regex '^[0-9a-f]{32}$' -- "$_polaris_nonce"; or return 0
    set -l hex (builtin string replace --all ':' a -- "$body" | builtin string replace --all ';' b | builtin string replace --all '<' c | builtin string replace --all '=' d | builtin string replace --all '>' e | builtin string replace --all '?' f)
    builtin test (builtin string sub -s 1 -l 2 -- "$hex") = '${acceptVersionHex}'; or return 0
    set -l flags (builtin string sub -s 3 -l 2 -- "$hex")
    set -l sep 0
    if builtin test "$flags" = 01
        set sep 1
    else if builtin test "$flags" != 00
        return 0
    end
    builtin test (builtin string sub -s 5 -l 32 -- "$hex") = "$_polaris_nonce"; or return 0
    set -l exp_bytes (builtin math "0x"(builtin string sub -s 37 -l 4 -- "$hex"))
    set -l exp_chars (builtin math "$exp_bytes * 2")
    builtin test $exp_bytes -gt 0 -a (builtin math "40 + $exp_chars") -lt $len; or return 0
    set -l exp_hex (builtin string sub -s 41 -l $exp_chars -- "$hex")
    set -l rep_hex (builtin string sub -s (builtin math "41 + $exp_chars") -- "$hex")
    set -l utf8_re '${acceptUtf8Regex}'
    builtin string match --quiet --regex -- "$utf8_re" "$exp_hex"; or return 0
    builtin string match --quiet --regex -- "$utf8_re" "$rep_hex"; or return 0
    set -l expected (builtin string replace --all --regex '(..)' '%$1' -- "$exp_hex" | builtin string unescape --style=url | builtin string collect)
    set -l replacement (builtin string replace --all --regex '(..)' '%$1' -- "$rep_hex" | builtin string unescape --style=url | builtin string collect)
    set -l full (_polaris_accept_join (builtin commandline -b) | builtin string collect --allow-empty --no-trim-newlines)
    set -l cursor (builtin commandline -C)
    set -l elen (builtin string length -- "$expected")
    builtin test $cursor -ge $elen; or return 0
    set -l before (_polaris_accept_join (builtin string sub -s 1 -l $cursor -- "$full") | builtin string collect --allow-empty --no-trim-newlines)
    builtin test (builtin string length -- "$before") -eq $cursor; or return 0
    set -l after (_polaris_accept_join (builtin string sub -s (builtin math "$cursor + 1") -- "$full") | builtin string collect --allow-empty --no-trim-newlines)
    set -l tail (_polaris_accept_join (builtin string sub -s (builtin math "$cursor - $elen + 1") -l $elen -- "$before") | builtin string collect --allow-empty --no-trim-newlines)
    builtin test "x$tail" = "x$expected"; or return 0
    set -l prefix ''
    if builtin test $cursor -gt $elen
        set -l head_len (builtin math "$cursor - $elen")
        set prefix (_polaris_accept_join (builtin string sub -s 1 -l $head_len -- "$before") | builtin string collect --allow-empty --no-trim-newlines)
    end
    set -l new_before "$prefix$replacement"
    if builtin test $sep -eq 1
        set new_before "$new_before "
        if builtin string match --quiet ' *' -- "$after"
            set after (_polaris_accept_join (builtin string sub -s 2 -- "$after") | builtin string collect --allow-empty --no-trim-newlines)
        end
    end
    builtin commandline -r -- "$new_before$after"
    builtin commandline -C (builtin string length -- "$new_before")
    builtin commandline -f repaint
    return 0
end

function _polaris_accept_bind
    set --global --unexport _polaris_accept_ok 0
    # Fish 4's CSI parser consumes ESC[= sequences before bind and leaks long bodies.
    builtin string match --quiet --regex '^[0-3]\.' -- "$FISH_VERSION"; or return 1
    set -l modes (builtin bind --list-modes 2>/dev/null)
    set -l target_modes
    for m in $modes
        if builtin test "$m" = paste -o "$m" = polaris_accept
            continue
        end
        builtin string match --quiet --regex '^[A-Za-z0-9_-]+$' -- "$m"; or return 1
        set -a target_modes $m
    end
    if builtin test (builtin count $target_modes) -eq 0
        set target_modes default
    end
    for m in $target_modes
        set -l existing (builtin bind -M "$m" \e'[=6973;' 2>/dev/null)
        if builtin test -n "$existing"
            if not builtin string match --quiet -- '*_polaris_accept_start*' "$existing"
                return 1
            end
        end
    end
    builtin bind -M polaris_accept '' _polaris_accept_abort 2>/dev/null; or return 1
    builtin bind -s -M polaris_accept -k nul _polaris_accept_abort 2>/dev/null; or true
    for hex in ${fishAbortHex}
        builtin bind -M polaris_accept -- (builtin printf "\\x$hex" | builtin string collect --no-trim-newlines) _polaris_accept_abort 2>/dev/null; or return 1
    end
    for c in 0 1 2 3 4 5 6 7 8 9 ':' ';' '<' '=' '>' '?'
        builtin bind -M polaris_accept "$c" "_polaris_accept_char '$c'" 2>/dev/null; or return 1
    end
    builtin bind -M polaris_accept '_' _polaris_accept_end 2>/dev/null; or return 1
    for m in $target_modes
        builtin bind -M "$m" -m polaris_accept \e'[=6973;' "_polaris_accept_start $m" 2>/dev/null; or return 1
    end
    set --global --unexport _polaris_accept_ok 1
    return 0
end

function _polaris_fish_a --on-event fish_prompt
    if builtin test "$fish_bind_mode" = polaris_accept
        _polaris_accept_abort
    end
    if builtin test "$_polaris_accept_init" != 1 -o "$_polaris_accept_kb" != "$fish_key_bindings"
        set --global --unexport _polaris_accept_init 1
        set --global --unexport _polaris_accept_kb "$fish_key_bindings"
        _polaris_accept_bind
    end
    if builtin string match --quiet '/*' -- "$PWD"
        set -l host (builtin string escape --style=url -- "$hostname" | builtin string replace --all -- / %2F)
        set -l path (builtin string escape --style=url -- "$PWD")
        builtin printf '${cwd}' "$host$path" "$_polaris_nonce"
    end
    if builtin test "$_polaris_accept_ok" = 1
        builtin printf '${acceptAnnounce}' "$_polaris_nonce"
    end
    builtin printf '${a}${nonceField}\007' "$_polaris_nonce"
end

function _polaris_fish_cancel --on-event fish_cancel
    if builtin test "$fish_bind_mode" = polaris_accept
        _polaris_accept_abort
    end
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
