# Security design

## Trust boundary

Remote cache artifacts are untrusted input. A cache hit can replace build outputs, so the server and its write policy are part of the software supply-chain boundary.

Servers must make keys immutable and return `409 Conflict` when a key already exists. Give read-write credentials only to trusted branches or workflows. A protocol-compatible client cannot repair a server that lets untrusted jobs win or overwrite shared keys.

## Extraction rules

The adapter rejects:

- absolute, Windows drive, UNC, backslash-ambiguous, NUL, and `..` entry paths;
- paths that resolve outside the staging output directory;
- duplicate metadata or output entries;
- devices, FIFOs, and other unexpected tar types;
- symlinks whose resolved target escapes staged outputs;
- entry paths or hard-link sources that traverse an archive symlink, and cyclic or excessive symlink chains;
- hard links whose target is unsafe or is not an extracted regular file;
- missing, oversized, truncated, or structurally invalid metadata;
- invalid tar checksums, truncated records, nonzero entry padding, or missing end markers;
- more than 100,000 entries including metadata, names or link targets over 4,096 UTF-8 bytes each, or more than 32 MiB of names and targets combined;
- compressed or expanded artifacts above configured limits, counting all decompressed tar bytes including headers and padding.

Extraction occurs under a cache-local temporary directory. Extracted directories retain owner read/write/traversal access so remote permission bits cannot block staged writes or cleanup. File execute bits are preserved without setuid/setgid bits. Only a completely validated entry is renamed into place, after which the legacy commit marker is written atomically. Remote machine identifiers and commit markers are never trusted or extracted.

The adapter streams gzip through Node’s zlib and implements tar framing for Nx cache archives. Its reader validates header checksums, bounds extended records, and requires two complete zero end blocks. Its writer emits USTAR entries and local PAX records for paths, link targets and numeric fields that need them.

## Transport

Tokens are read only from `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN`, never from runner configuration. Request errors do not include headers or authentication response bodies, which could echo a bearer token. HTTPS certificate validation follows Node.js defaults.

Uploads stop while compressing when the configured compressed-size limit is exceeded, and partial temporary archives are removed. The upload directory is private and its archive uses mode `0600`. Downloads stream directly through compressed-size accounting, gunzip, expanded-size accounting and tar parsing into cache-local staging; no downloaded archive file is created. Extraction waits for pending file writes and gzip integrity validation before installing an entry. An interrupted retry removes its partial staging directory before starting again. These bounds avoid buffering whole artifacts or completing an oversized upload archive before rejecting it.

## Optional diagnostics

`NODE_DEBUG=nx-remote-cache` uses Node's standard `debuglog`. Messages contain operational status, timing and byte counts, never configuration objects, URLs, authentication headers, artifact contents or server response bodies. Logging is disabled by default. Regression tests exercise retry/miss/upload/hit paths and assert that credentials and echoed response bodies are absent.

Node's own HTTP transport debugging is a separate facility and can dump request options. When an access token is present, configuration rejects enabled `http` or `https` debug namespaces before creating a request. This also catches wildcard `NODE_DEBUG=*`. Enable only the adapter namespace for troubleshooting. Other tools in a workspace own their own logging policy.
