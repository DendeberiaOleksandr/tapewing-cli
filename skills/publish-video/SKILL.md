---
name: publish-video
description: Publish or schedule a video file to YouTube Shorts, Instagram Reels or TikTok with the tapewing command, and check whether posts went live. Use when the user asks to post, publish, schedule or cancel a short video, or asks what happened to one.
---

# Publishing videos with Tapewing

The `tapewing` command does it all. Run `tapewing --help` for every option. It needs Node 22 or later and access to a Tapewing workspace. If the command isn’t there, ask the user before you install it with `npm install -g tapewing`. If it says to sign in first, ask the user to run `tapewing login` in their own terminal and allow it in the browser; on a server they set `TAPEWING_KEY` instead. Never ask for a key in chat, print it, or write it to a file.

## Before you publish

Posts are public, hard to take back, and by default nobody checks them after you. Publish only what the user, or the instructions of the job you run, asked for: this video, these accounts, this text, this time. If you wrote the text or settled anything else yourself, show it to the user and wait for their yes, or add `--for-approval`: then nothing goes out until an owner or admin approves it in Tapewing. Use that flag too whenever the user wants to look first.

1. `tapewing accounts` shows where you can post.
2. Settle the text, the accounts and the time. Without `--at` the post goes out as soon as possible. Give the time zone with `--tz`; ask if you don't know it.
3. For YouTube, three answers are the user's to give, so ask, or use the ones their instructions state. Never guess them:
   - `--youtube-privacy public|unlisted|private`
   - `--made-for-kids yes|no`
   - `--synthetic yes|no`: does it show realistic altered or AI-made content?
4. For TikTok, `--tiktok-privacy` is required. `public|friends|followers|private` posts to the profile. `draft` sends the video to the creator's TikTok drafts, without the text: the user finishes it in the TikTok app. TikTok wants a person to choose who can see each post, so ask, or use what their instructions state ("post it publicly" is an answer). Never pick it yourself. For a post on the profile, ask too what viewers may do (`--tiktok-allow comment,duet,stitch`, all off otherwise) and whether it promotes something (`--tiktok-disclose your-brand,branded-content`).
5. Add `--dry-run` to check the command. It uploads and posts nothing, and says whether the post waits for approval (`waitsForApproval`).

## Publish

```bash
tapewing publish lesson-06.mp4 \
  --to youtube,instagram \
  --caption "Ordering coffee in Spanish #spanish" \
  --caption-youtube "Ordering coffee in Spanish

Five phrases you can use today." \
  --at 2027-02-02T18:00 --tz Europe/Warsaw \
  --youtube-privacy public --made-for-kids no --synthetic no \
  --json
```

Each platform can have its own text: `--caption-youtube` (its first line becomes the title), `--caption-instagram`, `--caption-tiktok`.

Running the same command again is safe: it finds the publication made before. Do that after a timeout or a lost connection. Use `--again` only when the user wants the same video posted twice.

## Afterwards

`tapewing status <id> --wait --json` waits until it is over or a person has to act. Tell the user what happened on each platform, with the links.

- `AWAITING_APPROVAL`: you sent it for approval, or this key always waits. An owner or admin approves it in Tapewing. Give the user `dashboardUrl`. Don't try to get around it.
- `SCHEDULED`: goes out at its time. Don't wait for a post that is hours away.
- `PUBLISHED`: live; `url` has the link. With `toDrafts: true` it isn't live yet: the video is in the creator's TikTok drafts. Tell the user to open the notification in the TikTok app, paste the text and post it.
- `FAILED`: `error` says why. TikTok takes up to 5 unfinished drafts in 24 hours. Fix that before you make a new publication.
- `UNKNOWN`: the platform hasn't confirmed it and it may be live. Ask the user to look at the account. Don't post it again.

`tapewing cancel <id>` cancels a publication made with a key, before it is sent. To change one, cancel it and publish again with the new text or time.

Exit codes: 0 done, 1 failed, 2 wrong command, 3 still going when the wait ended.
