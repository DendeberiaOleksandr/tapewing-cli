# Tapewing command line

Publish short videos to YouTube Shorts, Instagram Reels and TikTok from a terminal, a script or an AI agent, with [Tapewing](https://tapewing.com). Sign in once, then say in each command where the video goes.

```bash
npm install -g tapewing
tapewing
```

`tapewing` on its own opens a menu: sign in, connect accounts, publish. It needs Node 22 or later, nothing else, and a Tapewing workspace. The full guide is at [tapewing.com/cli](https://tapewing.com/cli).

```bash
tapewing login
tapewing accounts
tapewing publish lesson-06.mp4 --to youtube,instagram --caption "5 verbs you use daily" \
  --youtube-title "5 Spanish verbs you use daily" --cover lesson-06.jpg \
  --youtube-privacy public --made-for-kids no --synthetic no
```

The command shows the upload, then each platform until it is over:

```
✓ YouTube @spanish_daily: published  https://www.youtube.com/shorts/…
✓ Instagram @spanish_daily: published  https://www.instagram.com/reel/…
```

`tapewing --help` lists everything. Add `--json` to get one JSON document on stdout, errors included.

- The video goes from your computer straight to Tapewing's storage, up to 4 GB.
- The same command run twice makes one publication. `--again` posts it once more on purpose.
- `--at 2027-02-02T18:00 --tz Europe/Warsaw` schedules a post. Follow it with `tapewing status <id> --wait`.
- `--dry-run` checks a command, shows what each platform would get, and posts nothing.
- What a platform would refuse is said before the upload.
- Covers: `--cover` takes a picture (YouTube, Instagram), `--cover-at` a frame of the video in seconds (TikTok, Instagram).
- Posts go out by themselves. Add `--for-approval` to have an owner or admin approve one in Tapewing first.
- Nothing is assumed about who sees a video or what they may do: YouTube needs a title and three answers, TikTok `--tiktok-privacy` and `--tiktok-allow`. Leave one out and the command names it. `--tiktok-privacy draft` leaves the video in the TikTok app, and you post it from there.
- Until TikTok approves Tapewing for public posts, use a draft. `tapewing accounts` says what works today.
- `tapewing login` opens Tapewing in the browser: check the code and click Allow. The computer gets a key of its own, kept in the macOS keychain, or elsewhere in `~/.config/tapewing/credentials.json`, readable only by you. `tapewing logout` revokes it.
- On a server, set `TAPEWING_KEY` to a key from https://tapewing.com/app/api-keys instead. Such a key can be made so that its posts always wait for approval. It goes before the saved one.
- The menu appears only for a person at a terminal. Agents and scripts get the help text.
- Uploaded files are remembered by a hash in `~/.local/state/tapewing`.

## With an AI agent

Sign in with `tapewing login`, then ask your agent to publish a video. It uses the access you gave this computer.

**Claude Code** needs nothing else. If it's on your computer, signing in adds `~/.claude/skills/tapewing-publish-video/SKILL.md`, which tells Claude how to publish and what to ask you first. Updating tapewing updates it, and signing out removes it. If you change or delete the file, it stays that way. With a `TAPEWING_KEY` instead of a sign-in, install the same thing as a plugin:

```bash
claude plugin marketplace add DendeberiaOleksandr/tapewing-cli
claude plugin install tapewing@tapewing
```

**Any other agent that can run commands:** ask it to publish with `tapewing`. `tapewing --help` tells it where to find the [same instructions](skills/publish-video/SKILL.md).

Tell the agent to use `--for-approval` when you want to look first, or give it a `TAPEWING_KEY` whose posts always wait. It can't approve posts or connect accounts.

## Development

`npm test` runs the tests against a fake server. `claude --plugin-dir .` tries the plugin. `TAPEWING_API_URL=http://localhost:8080` points the command at another Tapewing API, and `TAPEWING_KEYCHAIN=off` keeps keys in the file on a Mac too. The version is in `package.json` and `.claude-plugin/plugin.json`; keep them the same.

Questions and problems: support@tapewing.com.
