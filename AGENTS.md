# Agent and contributor guide

Säädin is a fork of Faikout (by RevK / Andrews & Arnold). Firmware only.

## Engineering constraints

- Säädin diverges from Faikout for good. Nothing is sent upstream, and the fork is never rebased onto or merged with upstream. Refactor, rename, or remove upstream code when that serves Säädin.
- Exception: make no logical changes to the S21 protocol code, that is `ESP/main/daikin_s21.h` and the S21 handling in `ESP/main/Faikout.c`. Reformatting it is fine. Build Säädin features on top of it, not into it.
- Make the smallest change that solves the problem. Match the surrounding style (indentation, naming, comment density) instead of imposing a new one.
- Do NOT enable hardware secure boot, flash encryption, or eFuse burning. These are permanent and can brick the board.
- Use ASCII `saadin` / `Saadin` in code, hostnames, binaries, and topics. Use "Säädin" only in display text.
- Settings are generated, not hand-written. `revk_settings` builds `ESP/main/settings.h` and `settings.c` from `ESP/main/settings.def` (and the library's `settings.def`). Those generated files are git-ignored. Add or change settings in `settings.def`; new demand-control settings (`demand.set`, `pid.kp`, …) go there. Do not edit the generated `settings.h` / `settings.c`.
- Do not commit binaries or build artifacts. Releases are published as GitHub Releases, not stored in the repo.
- Write C in ESP-IDF style: 4-space indent, K&R braces with function braces on their own line, 120 columns. `.clang-format` defines it, and prek runs clang-format and the whitespace checks from `.pre-commit-config.yaml`. Run `prek install` once per clone so the hooks run on every commit; `prek run --all-files` checks the whole tree.

## Git workflow

- Work on a branch and open a PR. Do not commit directly to `main`.
- Never merge PR's without explicit human approval.
- Log every user-visible change in `CHANGELOG.md`, under a heading for today's date (newest first).
- The "Changes from Faikout" section in `README.md` is a short, undated summary of how Säädin differs from Faikout. Update it only when a change alters that summary; do not add an entry per change.

## Building and verifying

- A C change under `ESP/` must build clean with `make <board>` (for example `make s3`, `make pico`) before it is called done.
- Docs, tooling, and repo housekeeping changes need no firmware build.
- A change to the graph page (`ESP/main/graph.js`) can be seen without flashing: `python3 -I Tools/graph-preview/preview.py` serves the page on localhost with `d3.min.js`, `protobuf.min.js` and `graph.js` from the tree and a log saved in `graph-logs/` (`--live` asks the device on each load, `--src` takes `graph.js` from another worktree). `--pull` pulls a log from the device first; it reads the device's protobuf reply with the `protobuf` package, so run it as `uv run --script Tools/graph-preview/preview.py --pull`. Its test is `uv run --script Tools/graph-preview/test_preview.py`.
- Agents do not flash hardware. Flashing over USB and checking behaviour on the real unit is done by the human. State plainly what was built and tested and what was not.

## Testing

- Write a failing (RED) test first, then make it pass. The test must fail for the right reason before the change exists.
- Test how the system behaves or should behave. Do not write tests whose only purpose is to assert that a feature was removed.
- Run logic on the host where possible instead of on hardware:
  - Use the air-con simulators in `Tools/Simulators` (`faikin-s21`, `faikin-x50`, `s21-control`) to exercise protocol and control behaviour without a board. `make` there builds them; they need `popt`.
  - Where it makes sense, factor control logic (for example the demand PI loop and defrost inference) so it compiles and runs as a plain host unit test, separate from the on-device build.
  - `make -C ESP test` runs the host tests. It needs `gcc`, and `node` for the test of the graph page's data logic (`ESP/main/graph.js`), which also reads a `/graph.pb` reply that the C test writes with `heatlog.c`'s encoder and checks it against the JSON of the same samples. It also builds the heat-review skill's `plant.c`, which runs `heatctl.c` against a model of the house and checks the size of `heatctl_params_t` and `heatctl_in_t`: when a change to either breaks that build, make `plant.c` follow in the same PR. And it runs the skill's `pbtest.py`, which reads a `/graph.pb` reply made by `heatlog.c` with the Python decoder: that needs `uv`, which fetches the `protobuf` package, and is skipped without it.

## Heating data from a device

- Use the `heat-review` skill (`.claude/skills/heat-review`) to pull a device's heat log, check it, fit the model of the house and the unit, and try a settings or firmware change in simulation before it goes on a device.
- Logs pulled from a device, and everything fitted from them or noted about them, live in `graph-logs/`, which is git-ignored. They are data from someone's own device and home: never commit them. The same goes for where the house is and the weather fetched for it.
- After changing one of the skill's scripts, run `python3 -I .claude/skills/heat-review/scripts/selftest.py`. It makes up its own logs and touches neither `graph-logs/` nor the network. After changing `graphpb.py`, `pull.py` or `ESP/main/heatlog.proto`, also run `uv run --script .claude/skills/heat-review/scripts/pbtest.py`.
- `pull.py` runs with `uv run --script` (see the skill's `SKILL.md`), as it needs the `protobuf` package; the skill's other scripts need only the standard library. `mise install` gets `uv`, and `node` for the graph page's test (`mise.toml`).
