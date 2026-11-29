import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
const [work,out]=process.argv.slice(2);
const ts=createRequire(join(work,'evaluator','package.json'))('typescript');
const result={};
for (const p of ['shortmark','graphlens']) {
  result[p]={};
  for (const phase of ['A','B']) {
    const repo=join(work,p+'-'+phase);
    const paths=execFileSync('git',['-C',repo,'ls-files'],{encoding:'utf8'}).trim().split(/\r?\n/).filter(s=>/\.(tsx?|js|mjs|cjs)$/.test(s));
    const imported=new Set(); const dynamic=[];
    function add(x){if(x&&!x.startsWith('.')&&!x.startsWith('/')) imported.add(x)}
    for (const path of paths) {
      const file=ts.createSourceFile(path,readFileSync(join(repo,path),'utf8'),ts.ScriptTarget.Latest,true);
      function visit(n){
        if ((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier) add(n.moduleSpecifier.text);
        if(ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||(ts.isIdentifier(n.expression)&&n.expression.text==='require'))){
          const spec=n.arguments[0];if(spec&&ts.isStringLiteralLike(spec))add(spec.text);else dynamic.push(path+':'+(file.getLineAndCharacterOfPosition(n.pos).line+1));
        }
        ts.forEachChild(n,visit);
      }
      visit(file);
    }
    result[p][phase]={staticExternalImportSpecifiers:[...imported].sort(),nonLiteralImports:dynamic};
  }
}
writeFileSync(join(out,'G2-imports.json'),JSON.stringify(result,null,2)+'\n');
