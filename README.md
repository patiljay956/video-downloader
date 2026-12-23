# Media Downloader

A small local web app for downloading videos from YouTube, Instagram and most other sites yt-dlp supports. Paste a link, pick a quality, and download it as a video, an MP3, the original audio or a picture. Every format yt-dlp can find is there too, if you want a specific one.

It runs only on your own computer (http://localhost:8765): one page, no accounts, no database.

> Use it for content you own or have the rights to use, such as your brand's own videos.

## Setup

| | Any computer, with Docker | Mac, without Docker |
| --- | --- | --- |
| Works on | Windows, Linux and Mac | Mac |
| Install first | [Docker Desktop](https://www.docker.com/products/docker-desktop/) (on Linux, Docker Engine is enough) | [Homebrew](https://brew.sh) |
| Open it | http://localhost:8765 | Double-click **Media Downloader.app** |
| Your files | The `downloads` folder in this folder | `~/Downloads/media-downloader`, or any folder you pick |
| Videos that need a sign-in | No | Yes, with your browser's sign-in |

You don't need to install yt-dlp for either one. The app gets it the first time it starts.

### Get the app

With [Git](https://git-scm.com/downloads):

```bash
git clone https://github.com/patiljay956/video-downloader.git
cd video-downloader
```

Without Git, click **Code → Download ZIP** at the top of [the GitHub page](https://github.com/patiljay956/video-downloader), unzip it and open a terminal in that folder. Git makes it easier to get new versions later.

Then follow one of the two setups below, in that folder.

Each computer keeps its own videos, settings and downloads list. Getting a new version doesn't touch them.

### Any computer, with Docker

Make sure Docker is running, then:

```bash
docker compose up -d
```

Then open http://localhost:8765. The first time takes a few minutes; after that it starts with Docker, so the page is always there. It's only reachable from the computer it runs on.

| To | Run |
| --- | --- |
| Stop it | `docker compose down` |
| Get the latest version | `git pull`, then `docker compose up -d --build` |
| Use another port | `PORT=8766 docker compose up -d`, or put `PORT=8766` in a file called `.env` |
| See what it's doing | `docker compose logs -f` |

On Linux the app writes as user 1000, normally the first user on the computer. If `id -u` says something else, run `chmod o+w downloads` once.

### Mac, without Docker

```bash
brew install node ffmpeg && npm ci --omit=optional && npm run make-app && open "Media Downloader.app"
```

The launcher starts the app in the background and opens the page; if the app is already running, it just opens the page. You can drag it to the Dock. To stop the app, use **Settings → Quit**. macOS may ask once for access to your Desktop and Downloads folders. If you move this folder, run `npm run make-app` again.

The launcher's output goes to `app.log`. You can also run the app in Terminal with `npm start`, and stop it with Ctrl-C. Use `NO_OPEN=1 npm start` to skip opening the browser, or `PORT=8766 npm start` to use another port.

To get the latest version, choose **Settings → Quit**, then:

```bash
git pull && npm ci --omit=optional && npm run make-app && open "Media Downloader.app"
```

If you already have Node.js 20 or newer but no Homebrew, `npm install` also gets a copy of ffmpeg (about 380 MB).

## Usage

1. **Paste a link.** Pasting a full link starts straight away; otherwise click **Get video**. Supported links:
   - YouTube: `watch?v=`, `youtu.be/`, `/shorts/`, `/embed/`, `/live/`
   - Instagram: `/reel/`, `/p/`, `/tv/`
   - Any other site yt-dlp supports, such as Facebook, X and Dailymotion. Some sites, like Reddit and Vimeo, may need **Settings → Use my sign-in from**. Copy-protected (DRM) videos can't be downloaded. If a link holds several videos, you get the first one.

   Tracking parameters such as `?si=`, `?igsh=` and `utm_…` are removed.
2. **Pick what you want.** The recommended quality is already selected, so you can just press Enter.
   - **Video**: one entry per resolution. Where the site offers H.264 it's used, because that plays on any device without converting. For anything else there's a **Convert it so it plays on any device** option (`libx264`, High profile, CRF 18, preset veryfast, AAC 192k, `+faststart`). It's on by default for videos up to 1080p and 10 minutes long.
   - **Audio**: MP3 at 320, 256, 192 or 128 kbps with cover art and tags, or the original audio as-is.
   - **Image**: the thumbnail, or a frame at the second you choose. Frames come from a video you've already downloaded; if there isn't one, they're read from the stream.
3. **Download.** **Downloads** shows live progress, then **Play** and **Show in Finder**. Several downloads can run at once.

**All formats** lists every stream yt-dlp found, with its codecs, bitrate and size, and explains which is best.

Files are saved to `~/Downloads/media-downloader/` as `Uploader - Title [resolution].ext`. You can change the folder in **Settings**. Characters that break on macOS or Windows drives are cleaned out of filenames. An existing file is never overwritten; the new one gets ` (2)`, ` (3)` and so on.

### Instagram

- Instagram often lists its ready-made MP4s with an unknown resolution and codec. The app runs `ffprobe` on each one's direct URL to fill in the real resolution, codec, bitrate and size, so you can compare formats honestly. When the same file is listed several times, it's shown once.
- If a post needs a login, you'll see a **Use my sign-in from** option (Chrome, Safari or Firefox). It passes `--cookies-from-browser` to yt-dlp. The app never asks for or stores passwords.
  - Chrome shows a Keychain prompt the first time; click "Always Allow".
  - Safari needs **Full Disk Access** for the app you start this from, Terminal or Media Downloader (System Settings → Privacy & Security).
  - You can switch it off again in Settings.

### MP4 or MKV?

The page always shows the type of file you'll get. Joining video and audio never re-encodes, so MP4 video is paired with MP4 audio and stays an MP4. Formats that don't fit in an MP4, such as YouTube's WebM streams, are saved as MKV.

### When something stops working

Sites change often, and an outdated yt-dlp is the most common reason a link fails. The app checks GitHub for a new release and shows an **Update** button at the top of the page. You can also open **Settings → Check for update**.

This downloads the latest official build into `./bin`, checks it against the checksum yt-dlp publishes, and uses it from then on, even if you also have yt-dlp from Homebrew.

Errors appear as a short message with a hint. yt-dlp's full output is under **Technical details**.

## How it works

| Where | What it does |
| --- | --- |
| `server.js` | Starting and stopping |
| `src/app.js` | Who may talk to the server, and the API routes |
| `src/media.js` | "Get video": runs `yt-dlp --dump-single-json`, probes unknown formats, remembers the answer for a few hours |
| `src/formats.js` | Turns yt-dlp's formats into the table, the short list and the recommendation |
| `src/spec.js` | Checks what the page asked to download |
| `src/jobs.js` | The downloads list: progress, cancel, history |
| `src/download.js` | yt-dlp's arguments and progress output |
| `src/ffmpeg.js` | Converting to H.264, and grabbing a frame |
| `src/tools.js`, `src/ytdlp-release.js` | Finding yt-dlp and ffmpeg; getting and updating yt-dlp |
| `src/process.js` | Runs and stops every child process |
| `shared/` | Text formatting used by both the server and the page |
| `public/` | The page: plain HTML, CSS and JavaScript modules, with no build step |

**A download** works in a hidden `.partial/<job>` folder inside the download folder. It hands yt-dlp what "Get video" already found, which saves reading the page twice. If those links have expired, it starts from the page again. The finished file is moved out under a name that can't clash, and the folder is deleted, also when you cancel or quit.

**Progress** reaches the page over one Server-Sent Events stream, `/api/events`, for all downloads together. Browsers allow only six connections to a server, so one stream per download would block the page.

**Security.** Every child process gets an argument array and no shell, so links and titles can never run as commands. The server listens on `127.0.0.1` and `::1` only (in Docker, `compose.yaml` does the same with the port), and refuses requests with a foreign `Host` or `Origin`, so other websites can't drive it. A Content Security Policy keeps the page to its own scripts.

**Files.** `settings.json`, `recent.json` (the downloads list) and `bin/` are next to the app, or in the `data` volume in Docker. Delete either JSON file to reset it.

| Environment variable | Default | |
| --- | --- | --- |
| `PORT` | `8765` | |
| `NO_OPEN` | | Set to `1` to not open the browser (same as `--no-open`) |
| `DATA_DIR` | the app's folder | Where the files above go |
| `DOWNLOAD_DIR` | `~/Downloads/media-downloader` | Where videos go until you pick a folder in Settings |
| `LISTEN_HOST` | `127.0.0.1` | The Dockerfile sets it to `0.0.0.0` |
| `IN_DOCKER` | | The Dockerfile sets it to `1`; the page then plays files in the browser and hides what can't work |

## Development

```bash
npm test
```

The tests need nothing installed and don't use the network: they start the real server with stand-ins for yt-dlp, ffmpeg and ffprobe from `test/fakes/`.
