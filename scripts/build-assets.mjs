import fs from 'node:fs/promises';
import {build} from 'esbuild';
import {openskpFixes} from './openskp-plugin.mjs';
export async function prepareAssets(){
 await fs.mkdir('src/shared',{recursive:true});
 await fs.copyFile('shared/studio-skills.js','src/shared/studio-skills.js');
 await fs.copyFile('shared/house-furniture.js','src/shared/house-furniture.js');
 await fs.copyFile('shared/mass-geometry.js','src/shared/mass-geometry.js');
 await fs.copyFile('shared/review-rubric.js','src/shared/review-rubric.js');await fs.copyFile('shared/design-workflow.js','src/shared/design-workflow.js');await fs.copyFile('shared/space-planning.js','src/shared/space-planning.js');await fs.copyFile('shared/plan-geometry.js','src/shared/plan-geometry.js');await fs.copyFile('shared/plan-underlay.js','src/shared/plan-underlay.js');await fs.copyFile('shared/program-requirements.js','src/shared/program-requirements.js');await fs.copyFile('shared/studio-actions.js','src/shared/studio-actions.js');await fs.copyFile('shared/studio-preview.js','src/shared/studio-preview.js');
 let patchedOpenSkp=false;
 const checkedPatch={...openskpFixes,setup(build){
   openskpFixes.setup({onLoad(options,load){
     build.onLoad(options,async args=>{const result=await load(args);patchedOpenSkp=true;return result});
   }});
 }};
 await build({entryPoints:['browser-workers/skp-worker.js'],bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,outfile:'src/skp-worker.js',plugins:[checkedPatch],legalComments:'inline'});
 if(!patchedOpenSkp)throw Error('OpenSKP texture patch was not applied.');
 await fs.copyFile('node_modules/pdfjs-dist/build/pdf.mjs','src/vendor/pdf.mjs');await fs.copyFile('node_modules/pdfjs-dist/build/pdf.worker.mjs','src/vendor/pdf.worker.mjs');await fs.copyFile('node_modules/pdfjs-dist/LICENSE','src/vendor/PDFJS-LICENSE.txt');await fs.cp('node_modules/pdfjs-dist/cmaps','src/pdf-cmaps',{recursive:true});await fs.cp('node_modules/pdfjs-dist/standard_fonts','src/pdf-fonts',{recursive:true});
}
