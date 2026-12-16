/**
 * Account Settings' stylesheet: DESIGN.md's Moonlit dark and light values as the Paper mockups
 * (ENG-1707) set them. Dark is default; light follows the system, or `data-theme` overrides it.
 */

const DARK = `
  --ground:#151618;--panel:#1A1B1D;--card:#26272B;--well:#1A1B1D;--identity:#1A1B1D;
  --nav-selected:#26272B;--confirm:#151618;--avatar:#3A3D4A;
  --hairline:#FFFFFF0F;--outline:#FFFFFF14;--cancel-outline:#BCD3FF66;
  --strong:#F4F5F7;--text:#E3E4E8;--subtle:#9A9CA4;--faint:#686A72;
  --starlight:#BCD3FF;--star-core:#F4F5F7;
  --danger:#F0645A;--on-danger:#1A1B1D;--danger-text:#F37B72;
  --primary:#E3E4E8;--on-primary:#1A1B1D;color-scheme:dark;`;

const LIGHT = `
  --ground:#F3F3F5;--panel:#FBFBFC;--card:#FFFFFF;--well:#F4F4F6;--identity:#F4F4F6;
  --nav-selected:#FFFFFF;--confirm:#F3F3F5;--avatar:#DADCE3;
  --hairline:#0000000F;--outline:#00000014;--cancel-outline:#BCD3FF66;
  --strong:#17181A;--text:#333438;--subtle:#66686F;--faint:#A4A6AC;
  --starlight:#4F82E8;--star-core:#FFFFFF;
  --danger:#D23B30;--on-danger:#FFFFFF;--danger-text:#BF3228;
  --primary:#17181A;--on-primary:#FFFFFF;color-scheme:light;`;

export const STYLE = `
:root{${DARK}}
@media (prefers-color-scheme:light){:root:not([data-theme=dark]){${LIGHT}}}
:root[data-theme=light]{${LIGHT}}
*{box-sizing:border-box;margin:0}
html,body{height:100%}
body{background:var(--ground);color:var(--text);font:12px/16px "Inter",system-ui,-apple-system,sans-serif;
  -webkit-font-smoothing:antialiased;font-synthesis:none;overflow-wrap:anywhere}
a{color:inherit;text-decoration:none}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0}
button:disabled{cursor:default}
:focus-visible{outline:2px solid var(--starlight);outline-offset:2px}
.mono{font-family:"JetBrains Mono",ui-monospace,"SF Mono",Menlo,monospace}
.subtle{color:var(--subtle)}
.strong{color:var(--strong)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}

.settings{display:flex;min-height:100vh}
.nav{width:264px;flex-shrink:0;display:flex;flex-direction:column;gap:4px;padding:22px 14px 14px}
.brand{display:flex;align-items:center;gap:8px;padding:0 10px 18px;color:var(--strong);font-size:14px;line-height:18px;font-weight:600}
.identity{display:flex;align-items:center;gap:10px;padding:10px;margin-bottom:14px;border-radius:12px;background:var(--identity)}
.avatar{width:32px;height:32px;border-radius:8px;background:var(--avatar);flex-shrink:0;object-fit:cover}
.identity .who{font-size:13px;font-weight:500}
.nav-item{display:flex;align-items:center;height:32px;padding:0 11px;border-radius:999px;font-size:13px;font-weight:500;border:1px solid transparent}
.nav-item[aria-current=page]{background:var(--nav-selected);border-color:var(--hairline);padding:0 10px}
.nav-item:hover:not([aria-current=page]){background:var(--hairline)}
.nav-spacer{flex-grow:1}
.nav-out{font-weight:400;color:var(--subtle)}
.nav-refusal{padding:4px 11px 0}
.panel{flex-grow:1;display:flex;justify-content:center;background:var(--panel);border-radius:18px;margin:8px 8px 8px 0;padding:0 24px 40px}
.page{width:760px;max-width:100%;display:flex;flex-direction:column;gap:20px;padding-top:30px}
.head{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;padding-bottom:4px}
.head h1{color:var(--strong);font-size:22px;line-height:28px;font-weight:600;letter-spacing:-0.01em}
.head p{color:var(--subtle);font-size:13px;line-height:18px;margin-top:4px}

.card{background:var(--card);border-radius:16px;box-shadow:inset 0 0 0 1px var(--hairline);display:flex;flex-direction:column;gap:8px;padding:0 8px}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 8px 4px;min-height:42px}
.card-head h2{color:var(--strong);font-size:14px;line-height:20px;font-weight:500}
.card-foot{display:flex;align-items:center;min-height:44px;padding:0 0 0 8px;color:var(--subtle)}
.card-end{height:4px}
.well{background:var(--well);border-radius:12px;display:flex;flex-direction:column}
.row{display:flex;flex-direction:column;gap:12px;padding:12px 16px;position:relative}
.well>:is(.row,.field)+:is(.row,.field)::before{content:"";position:absolute;top:0;left:16px;right:16px;height:1px;background:var(--hairline)}
.row-main{display:flex;align-items:center;gap:12px}
.row-text{flex:1 1 0;display:flex;flex-direction:column;min-width:0}
.row-name{font-size:13px;line-height:18px}
.row-line{color:var(--subtle)}
.row.compact{padding:10px 16px}
.signin{display:flex;align-items:center;gap:12px}
.signin .row-name{width:200px;flex-shrink:0}
.signin .row-line{flex-grow:1}
.mark{width:8px;height:8px;border-radius:2px;flex-shrink:0}
.key{font-size:11px;line-height:14px;color:var(--subtle)}
.kicker{font-size:10px;line-height:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--subtle)}

.btn{display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 12px;border-radius:999px;font-size:12px;font-weight:500;white-space:pre;flex-shrink:0}
.btn.outline{border:1px solid var(--outline)}
.btn.cancel{border:1px solid var(--cancel-outline)}
.btn.danger{background:var(--danger);color:var(--on-danger)}
.btn.text{padding:0;height:auto}
.btn.primary{height:40px;width:100%;gap:8px;background:var(--primary);color:var(--on-primary);font-size:13px}
.btn:disabled{opacity:.6}
.btn.outline:hover:not(:disabled),.btn.cancel:hover:not(:disabled){background:var(--hairline)}
.confirm{display:flex;align-items:center;gap:12px;padding:12px;border-radius:10px;background:var(--confirm);border:1px solid var(--hairline)}
.confirm-body{flex:1 1 0;min-width:0}
.confirm-actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
.refusal{color:var(--danger-text);margin-top:4px}
.notice{display:flex;align-items:center;gap:8px;padding:10px 16px;border-radius:12px;background:var(--card);box-shadow:inset 0 0 0 1px var(--hairline);color:var(--text)}
.empty{padding:28px 16px;display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center}
.empty strong{color:var(--strong);font-size:13px;line-height:18px;font-weight:500}
.empty p{color:var(--subtle);max-width:420px}
.empty .btn{margin-top:8px}
.skeleton{height:10px;border-radius:5px;background:var(--hairline)}
.skeleton.short{width:38%}.skeleton.long{width:56%}
.loading .row-text{gap:8px}
.field{display:flex;justify-content:space-between;gap:16px;padding:12px 16px;position:relative}

.solo{min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--panel);padding:24px;position:relative}
.solo-card{width:420px;max-width:100%;background:var(--card);border-radius:16px;box-shadow:inset 0 0 0 1px var(--hairline);padding:32px;display:flex;flex-direction:column;gap:24px}
.solo-card h1{color:var(--strong);font-size:22px;line-height:28px;font-weight:600;letter-spacing:-0.01em}
.solo-card .lede{color:var(--subtle);font-size:13px;line-height:18px;margin-top:6px}
.actions{display:flex;flex-direction:column;gap:10px}
.aside{text-align:center;color:var(--subtle)}
.aside a,.aside button{color:var(--text)}
.steps{list-style:none;padding:0;text-transform:uppercase;display:flex;flex-wrap:wrap;gap:16px;border-top:1px solid var(--hairline);padding-top:16px;font-size:10px;line-height:14px;letter-spacing:.06em;color:var(--faint)}
.steps .now{color:var(--text)}
.steps .done{color:var(--subtle)}
.foot{position:absolute;bottom:20px;left:0;right:0;text-align:center;color:var(--faint);font-size:11px;line-height:14px}
.gh{width:16px;height:16px;border-radius:8px;background:var(--on-primary)}

@media (max-width:760px){
  .settings{flex-direction:column}
  .nav{width:auto;flex-direction:row;flex-wrap:wrap;padding:14px}
  .brand,.identity{width:100%}
  .nav-spacer{display:none}
  .panel{margin:0 8px 8px;padding:0 12px 24px}
  .signin{flex-wrap:wrap}
  .signin .row-name{width:auto}
  .confirm{flex-direction:column;align-items:stretch}
  .confirm-actions{justify-content:flex-end;flex-wrap:wrap}
}
@media (prefers-reduced-motion:no-preference){.btn,.nav-item{transition:background-color .12s ease-out}}
.code{font-size:28px;line-height:36px;letter-spacing:.14em;color:var(--strong);text-align:center;padding:16px;border-radius:12px;background:var(--panel);box-shadow:inset 0 0 0 1px var(--hairline);white-space:nowrap}
.center{text-align:center}
.list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:6px;color:var(--text)}
`;
