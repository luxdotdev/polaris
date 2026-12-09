// Portions adapted from withfig/autocomplete@aef52acff84c45edde61ae610cc2c964802b9a38 (MIT)
import{s}from"./_chunk-f0fdjfy3.mjs";var c={name:"bunx",args:{name:"command",isCommand:!0,generators:{script:["bash","-c","until [[ -d node_modules/ ]] || [[ $PWD = '/' ]]; do cd ..; done; ls -1 node_modules/.bin/`"],postProcess:function(o){let e=[...s].reduce((n,{name:t})=>[...n,t],[]);return o.split(`
`).filter((n)=>!e.includes(n)).map((n)=>({name:n,icon:"fig://icon?type=command",loadSpec:n}))}},description:"The command to run",suggestions:[...s]}},r=c;export{r as default};
