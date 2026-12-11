// Bakes the island's cards from the raw models with a worktree's bake code.
//   bun rebake.ts <worktree> <raw dir> <out dir>
const [tree, raw, out] = process.argv.slice(2);
const { bakeCards } = await import(`${tree}/tools/samples/blender/impostor-cards.ts`);
for (const model of ['trees', 'shrubs']) await bakeCards(`${raw}/${model}.glb`, out, model);
