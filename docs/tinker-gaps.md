# Tinker gaps

Findings of `tinker check` that wait on a Tinker change. Each marked line has `// tinker-gap: G<n>` on the line above it.

## G1: tinker/plain flags a closure inside an operation's run

A closure that reads names of the `run` around it (a dep, the input, a value of the run) is the shape the operation skill
allows ("keep a closure: a function that reads a name of the function around it"). Tinker 0.36.12 passed these; 0.45.0
flags each one as "a plain function". Upstream: lagz0ne/tinkered#134. When it is fixed, remove the markers.

- Status: closed: Tinker 0.48.0 passes these closures (lagz0ne/tinkered#134); the markers are gone.
- Lines: 0
