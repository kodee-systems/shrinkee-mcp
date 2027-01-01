# Changelog

## 0.1.0 — 2027-01-01, first public release

- Four tools: `find_images`, `optimize_images`, `resize_images` and `check_account`
- Optimizes, resizes and converts the pictures of a folder: WebP, AVIF, JPEG, PNG and JPEG XL, and HEIC, TIFF and GIF as input
- Works only in the folder the client started it in and in the folders named with `--allow-dir`; originals are never changed
- A picture whose result exists is skipped, two pictures with one result name are not both sent, and the answer says how many images were charged
- More than 50 pictures need a confirmation, and a run has a limit of its own (`--max-images-per-session`)
- `dry_run` shows the plan without sending anything
- A long job reports progress and stops starting new pictures after 45 seconds; calling again goes on where it ended
- `find_images` looks at a folder for at most 20 seconds and says when the answer is partial
- Works with clients of the 2026-07-28 revision of the protocol and of the older revisions
