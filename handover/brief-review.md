# Reviewer's task

Read `$S/brief-common.md` and your builder's brief (named in your task) first. You are the
adversarial reviewer that AGENTS.md asks for: you start with the builder and try to disprove its
work. You do not edit the builder's worktree. To run anything, make your own copy (`git worktree
add` under `$S/review-<your name>` from the builder's pushed branch) and run there; use ports 7380 and
up.

1. When the builder sends its design or its first causes note (it goes to the lead; ask the builder
   for a copy, or read its report file), check it against the brief's finish line and the code.
   Send the builder your objections at once, and copy the lead on anything that blocks.
2. As the work lands, verify every claim yourself: run the tests, run the measurements, look at the
   pictures. Look for what the builder did not test: other presets, WebGL2 as well as WebGPU,
   other screen sizes, shadows, instance batches, meshes made in code, files from the asset tool,
   memory, load time, the first frame, download size.
3. Write your findings to your review file (named in your task), most severe first, each with how to
   reproduce it and whether you confirmed it. Send the builder each confirmed bug. When the builder
   says it is done, run your checks again and send the lead a final verdict: ready or not, and why.
