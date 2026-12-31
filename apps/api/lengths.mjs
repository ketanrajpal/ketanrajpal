import ts from "typescript";
import { readFileSync, globSync } from "node:fs";
for (const file of globSync([
  "api/**/*.ts",
  "*.test.mjs",
  "lengths.mjs",
  "../cloud/*.ts",
  "../cloud/*.mjs",
  "../../scripts/deploy.mjs",
])) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const line = (offset) =>
    source.getLineAndCharacterOfPosition(offset).line + 1;
  function visit(node) {
    if (ts.isFunctionLike(node) && node.body) {
      const start = line(node.getStart());
      const length = line(node.end) - start + 1;
      if (length > 30) {
        console.error(file, start, length);
        process.exitCode = 1;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
