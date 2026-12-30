import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=new URL('../',import.meta.url);
const lab=new URL('../lab/',import.meta.url);
const auditFiles=[new URL('../lab/audits/texture-audit.js',import.meta.url),new URL('../lab/audits/static-streaming-audit.js',import.meta.url)];

test('laboratory and its asset audits use compiled engine, never browser source imports',async()=>{
 const files=(await readdir(lab)).filter(name=>name.endsWith('.js')).map(name=>new URL(name,lab));
 for(const file of [...files,...auditFiles]){
  const code=await readFile(file,'utf8');
  assert.doesNotMatch(code,/^\s*import\s+[^;]*?from\s*['"][^'"]*\/src\//m,fileURLToPath(file));
  if(code.includes('__xacteryxModule('))assert.match(code,/import\s*\{__xacteryxModule\}\s*from\s*['"][^'"]*\/build\/xacteryx-engine\.min\.js['"]/,fileURLToPath(file));
 }
 const server=await readFile(new URL('../editor/server.js',import.meta.url),'utf8');
 assert.match(server,/if\(path\.startsWith\('\/src\/'\)\)throw Error/);
});


test('laboratory authors editor cursor only through opaque scene metadata',async()=>{
 const files=(await readdir(lab)).filter(name=>name.endsWith('.js'));
 for(const name of files){
  const source=await readFile(new URL(name,lab),'utf8');
  assert.doesNotMatch(source,/\b(?:original|scene|document)\.editor(?:Cursor|Viewport)\s*=/,name);
  assert.doesNotMatch(source,/\bvalidateEditorViewport\b/,name);
 }
 const main=await readFile(new URL('main.js',lab),'utf8');
 assert.match(main,/\(original\.metadata\?\?=\{\}\)\.editorCursor\s*=\s*\[2,1,3\]/);
});

test('physical laboratory checks independent distance and weather fog composition',async()=>{
 const panel=await readFile(new URL('../lab/panel-audit.js',import.meta.url),'utf8');
 const performance=await readFile(new URL('../lab/performance-audit.js',import.meta.url),'utf8');
 assert.match(panel,/checks\.atmosphereManagedMedium=.*distanceFogFields/);
 assert.match(panel,/settings\.environment\.weather\.enabled/);
 assert.match(panel,/label span, \.vector-property \.property-label/); // Color is a vector row, not a label.
 assert.ok(performance.indexOf('const hazeRestored=')<performance.indexOf('env.configureAtmosphere({enabled:false})'),'Sky stability must be measured before destructive fog fixtures');
 assert.match(performance,/mode:'global',color:\[\.85,\.15,\.12\],density:\.035/);
 assert.match(performance,/fogDensity:\.045,fogColor:\[\.08,\.7,\.9\]/);
 assert.match(performance,/r\.render\(e\.camera\);ctx\.drawImage\(canvas,0,0\);/);
 assert.match(performance,/const doubleFog|let doubleFog/);
 for(const term of ['clearToDistance','distanceToCombined','weatherToCombined','restoration===0','distanceUniformStable','doubleFog.passed']){
  assert.ok(performance.includes(term),`Missing physical fog verification: ${term}`);
 }
 assert.doesNotMatch(performance,/fogMode==='atmosphere'/);
});
