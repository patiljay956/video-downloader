// Friendly errors. Every error the UI sees has a code, a one-line message, an
// optional hint and the raw yt-dlp/ffmpeg output for the "details" block.

export class AppError extends Error {
  constructor(code, message, { hint = '', details = '', status = 400 } = {}) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.details = details;
    this.status = status;
  }

  toJSON() {
    return { code: this.code, message: this.message, hint: this.hint, details: this.details };
  }
}

export const FFMPEG_MISSING = {
  message: "ffmpeg isn't installed.",
  hint: 'Run "brew install ffmpeg" in Terminal, then restart the app.',
};

const COOKIE_HINT =
  'Pick the browser where you are signed in and try again. yt-dlp reads that browser\'s cookies; you are never asked for a password and nothing is stored.';

// Checked in order; the first match wins. Patterns run against yt-dlp's ERROR lines.
const RULES = [
  {
    code: 'cookies',
    test: /cookies database|cookies\.(binarycookies|sqlite)|could not (find|copy) .*cookie|failed to (decrypt|load)|keyring|keychain|unsupported browser/i,
    message: "Couldn't read your browser's cookies.",
    hint: 'Safari: give the app you start this from (Terminal or Media Downloader) Full Disk Access (System Settings → Privacy & Security). Chrome: click "Always Allow" on the Keychain prompt. Or turn "Use my sign-in from" off in Settings.',
  },
  {
    code: 'disk_full',
    test: /No space left on device/i,
    message: 'Your disk is full.',
    hint: 'Free up some space, or pick a folder on another drive in Settings.',
  },
  {
    code: 'ffmpeg_missing',
    test: /(ffmpeg|ffprobe)[^\n]*(not found|not installed|could not be found)|requested merging of multiple formats but ffmpeg/i,
    message: FFMPEG_MISSING.message,
    hint: FFMPEG_MISSING.hint,
  },
  {
    code: 'drm',
    test: /\bDRM\b/i,
    message: 'This video is copy-protected (DRM).',
    hint: "yt-dlp can't download protected streams such as Netflix, Prime Video or Spotify.",
  },
  {
    code: 'format',
    test: /Requested format is not available/i,
    message: "That format isn't offered any more.",
    hint: 'Get the video again. Stream lists change, and links expire after a few hours.',
  },
  {
    code: 'private',
    test: /private video|this video is private|account is private|is private\b/i,
    message: 'This video is private.',
    hint: `If your account has access, use cookies from your browser. ${COOKIE_HINT}`,
  },
  {
    code: 'login',
    test: /login required|log ?in to|sign in to confirm|not a bot|use --cookies|--cookies-from-browser|age-restricted|confirm your age|inappropriate for some users|members-only|join this channel|empty media response|rate-limit|HTTP Error 429|Too Many Requests|requires authentication/i,
    message: 'This needs a logged-in session.',
    hint: COOKIE_HINT,
  },
  {
    code: 'unavailable',
    test: /unavailable|has been removed|no longer available|does not exist|isn't available|is not available|HTTP Error 404|404: Not Found|terminated|copyright claim|there is no video|no video formats|post not found|deleted/i,
    message: 'This video was removed or is unavailable.',
    hint: 'Check that the link opens in your browser while logged out.',
  },
  {
    // Must come before "network": yt-dlp words this as "unable to download
    // video data: HTTP Error 403", but the site did answer.
    code: 'forbidden',
    test: /HTTP Error 403|403: Forbidden/i,
    message: 'The site refused the download (error 403).',
    hint: 'Usually yt-dlp is out of date. Open Settings → Check for update, then get the video again. If it is already up to date, the site may be blocking your connection.',
  },
  {
    code: 'network',
    test: /Unable to download (webpage|API page|JSON|video data)|getaddrinfo|nodename nor servname|Name or service not known|timed out|timeout|Connection (refused|reset|aborted)|Network is unreachable|Temporary failure|ECONNRESET|ENOTFOUND|SSL|urlopen error|Failed to resolve|No route to host|RemoteDisconnected|IncompleteRead/i,
    message: "Couldn't reach the site.",
    hint: 'Check your internet connection and try again.',
  },
  {
    code: 'invalid_url',
    test: /Unsupported URL|is not a valid URL/i,
    message: 'yt-dlp found no video at this link.',
    hint: "Check that it's the page of a single video. Not every site is supported.",
  },
  {
    code: 'outdated',
    test: /Unable to extract|Signature extraction|nsig|n challenge|please report this issue|yt-dlp -U|latest version/i,
    message: "yt-dlp couldn't read this page.",
    hint: 'Sites change often. Open Settings → Check for update, then try again. If it is already up to date, the site may be blocked on your network.',
  },
];

// Turn yt-dlp's stderr into an AppError. Only ERROR lines are matched, because
// yt-dlp also prints harmless info lines ("Extracting cookies from chrome").
export function fromYtdlp(stderr) {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const errorLines = lines.filter((l) => /^ERROR:|Error:|PermissionError|Traceback/.test(l));
  const haystack = (errorLines.length ? errorLines : lines.slice(-5)).join('\n');
  const rule = RULES.find((r) => r.test.test(haystack));
  const details = stderr.trim();
  if (rule) return new AppError(rule.code, rule.message, { hint: rule.hint, details, status: 422 });
  const summary = errorLines[0]?.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '') ?? 'yt-dlp failed.';
  return new AppError('failed', summary.length > 200 ? `${summary.slice(0, 200)}…` : summary, {
    hint: 'Updating yt-dlp (Settings → Check for update) fixes most problems.',
    details,
    status: 422,
  });
}
