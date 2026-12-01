# Mission

Mission-based development for Paseo. A mission is one piece of work. One agent, its lead, holds it: it plans, does the
work, checks it and reports. The plugin gives leads the tools for that:

- a **ledger** for each mission: an append-only file of streams (one line of work each), with a check for each stream
  that the tool runs itself;
- a **road**: the legs of the mission from the start to the end; each report to the human starts with it;
- a **board**: all live missions of a project on one screen, with what waits on the human.

The same commands are a command line (`mission`) and agent tools (`mission_road`, `mission_open`, ...). They are only
there for agents that work in a project of the config file. The Mission tab of a workspace shows the board of its
project and the road of each mission.
