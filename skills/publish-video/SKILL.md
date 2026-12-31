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
3. For YouTube, write a title (`--youtube-title`, up to 100 characters) and a description (`--youtube-description`). Add tags, language and category when you know them (`--youtube-tags`, `--youtube-language`, `--youtube-audio-language`, `--youtube-category`). Three answers are the user's to give, so ask, or use the ones their instructions state. Never guess them:
   - `--youtube-privacy public|unlisted|private`
   - `--made-for-kids yes|no`
   - `--synthetic yes|no`: does it show realistic altered or AI-made content?
4. For TikTok, `--tiktok-privacy` is required. `public|friends|followers|private` posts to the profile. `draft` sends the video to the creator's TikTok drafts, without the text: the user finishes it in the TikTok app. TikTok wants a person to choose who can see each post, so ask, or use what their instructions state ("post it publicly" is an answer). Never pick it yourself. For a post on the profile, `--tiktok-allow` is required too: what viewers may do, `all`, `none` or some of `comment,duet,stitch`. Ask that as well, and whether the video promotes something (`--tiktok-disclose your-brand,branded-content`). `tapewing accounts` says when TikTok limits what an account can do; until TikTok approves Tapewing for public posts, offer a draft.
5. A cover is optional. `--cover <image>` is a JPEG or PNG picture, for YouTube and Instagram. `--cover-at <seconds>` is a frame of the video, for TikTok and Instagram. TikTok takes only a frame and YouTube only a picture, so for both give both.
6. Add `--dry-run` to check the command. Tapewing checks everything it can, uploads and posts nothing, and shows what each platform would get.

## Publish

```bash
tapewing publish lesson-06.mp4 \
  --to youtube,instagram \
  --caption "Ordering coffee in Spanish #spanish" \
  --youtube-title "Ordering coffee in Spanish" \
  --youtube-description "Five phrases you can use today." \
  --youtube-tags "spanish,learn spanish" --youtube-language en --youtube-category Education \
  --youtube-privacy public --made-for-kids no --synthetic no \
  --cover lesson-06.jpg \
  --json
```

`--at 2027-02-02T18:00 --tz Europe/Warsaw` schedules it instead. Each platform can have its own text: `--youtube-description`, `--caption-instagram`, `--caption-tiktok`.

A post for now makes the command wait until every platform has answered, usually a few minutes and 15 at most. Give the command that long: raise your tool's time limit or run it in the background. If it is cut off, run the same command again: it finds the publication made before, posts nothing twice and goes on waiting. `--no-wait` comes back at once. Use `--again` only when the user wants the same video posted twice.

## Afterwards

Tell the user what happened on each platform, with the links. A `note` says what didn’t work on a post that did go out, such as its cover: pass it on. For a scheduled post, or after `--no-wait`, look with `tapewing status <id> --wait --json`.

- `AWAITING_APPROVAL`: you sent it for approval, or this key always waits. An owner or admin approves it in Tapewing. Give the user `dashboardUrl`. Don't try to get around it.
- `SCHEDULED`: goes out at its time. Don't wait for a post that is hours away.
- `PUBLISHED`: live; `url` has the link. With `toDrafts: true` it isn't live yet: the video is in the creator's TikTok drafts. Tell the user to open the notification in the TikTok app, paste the text and post it.
- `FAILED`: `error` says why. TikTok takes up to 5 unfinished drafts in 24 hours. Fix that before you make a new publication.
- `UNKNOWN`: the platform hasn't confirmed it and it may be live. Ask the user to look at the account. Don't post it again.

`tapewing cancel <id>` cancels a publication made with a key, before it is sent. To change one, cancel it and publish again with the new text or time.

Exit codes: 0 done, 1 failed, 2 wrong command, 3 still going when the wait ended.
