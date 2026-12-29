import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('./'+name,import.meta.url),'utf8');
export const page=read('panel.html')
  .replace('/* theme */',()=>read('theme.css'))
  .replace('/* transport */',()=>read('transport.js'))
  .replace('/* ui */',()=>read('ui.js'));
