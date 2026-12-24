import { stopTree } from './stop-tree';

// stdin is a pipe nobody writes to: it ends when the process that holds it does, killed or not
for await (const _ of Bun.stdin.stream()) {
}

process.argv.slice(2).map(Number).forEach(stopTree);
