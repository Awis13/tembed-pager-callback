# tembed-pager-callback

One static page. It is the OAuth redirect target for a personal ESP32 pager
firmware, and the only thing it does is hand an authorization code from a phone
browser to a device on the same home network.

Served by GitHub Pages from the default branch root:
<https://awis13.github.io/tembed-pager-callback/>

## Why it exists

The pager talks to Spotify with Authorization Code + PKCE. That flow ends with
the provider redirecting the browser to a registered redirect URI carrying the
authorization code — and Spotify refuses to register a plain `http://` redirect
URI for anything except loopback. A device sitting on the LAN is not loopback,
so the redirect cannot go straight to it. It goes here instead, to somewhere
`https://`, and this page passes the code the rest of the way.

The last hop is a **button**, not a redirect. Mobile browsers block or silently
drop an automatic navigation from `https://` to `http://`, while a top-level
navigation the user taps is allowed. A `fetch()` or `XHR` to the device would be
mixed content and is refused outright, so that is not an option either.

## It holds no secrets

There is no secret here to hold. The pager is a public OAuth client: it has no
client secret, and none exists to leak. The only secret in the flow is the PKCE
**code verifier**, which never leaves the device — this page never sees it, and
the authorization code it does see redeems nothing without it.

Beyond that, the page:

- has no build step, no dependencies, no analytics, no fonts, and loads nothing
  from any host;
- sets no cookies and stores nothing;
- never displays the authorization code and never puts it in the document title;
- passes the code on only after checking the target.

### What the *host* sees

"Holds no secrets" is a claim about this page, not about the server it is served
from. Every callback arrives as a request to `awis13.github.io` with the
authorization code and the state **in the query string**, so both are in
GitHub's access logs and in any referrer or proxy record along the way. That is
inherent to using a hosted redirect URI and is not something a static page can
do anything about.

It is survivable rather than alarming, and PKCE is why: a code in a log redeems
nothing without the verifier, which never left the device, and a code is
single-use and short-lived besides. But it is worth stating rather than leaving
implied — if that trade is unacceptable, the answer is a different redirect
strategy, not a different page.

## What it checks before building a link

The device's LAN address travels in the OAuth `state` parameter, because the
page has no other way to learn it. That is what the checks below are for.

Be precise about what they buy. They stop this page pointing a tap at a host on
the public internet — which is what would make a page on a public domain useful
to somebody else. They do **not** make a crafted link harmless: anyone who can
get you to open a URL of their choosing can make your tap issue one GET to an
address on *your* network, since any RFC 1918 address passes. What bounds that
is the shape of the request rather than the address check — the scheme, the
path and both parameter names are literals in the page, and the two values go
through `encodeURIComponent`, so the request cannot be anything but this one,
and it goes nowhere until you tap it.

`state` is exactly 29 characters, with no separators:

```
1 AAAAAAAA PPPP nnnnnnnnnnnnnnnn
| |        |    |
| |        |    16 characters of the base64url alphabet: a nonce the device keeps
| |        port, 4 uppercase hex digits
| the four address octets, 8 uppercase hex digits, first octet first
version
```

Every character is in the URL unreserved set, so the value arrives byte for byte
as the device wrote it.

A link is built only if all of these hold, and otherwise the page says plainly
what was wrong:

- `code` and `state` are both present;
- `state` matches the grammar above exactly, including its length;
- the address is in one of the three RFC 1918 private ranges — `10/8`,
  `172.16/12`, `192.168/16`. Loopback is rejected too: the pager is a separate
  device, never the phone;
- the port is 1–65535.

If Spotify redirects with `?error=…` instead — the user declined, or the request
was rejected — that is reported as such.

The nonce is not checked here and is not this page's business: the device
compares it against the one it issued and refuses any callback that does not
match.

JavaScript is required, because the code arrives in the query string and reading
it from there is the whole job. Without it the page says so.

## Tests

```
node test.js
```

No dependencies and no browser. `test.js` cuts the parse-and-validate functions
out of `index.html` between its two `testable core` markers and runs them
directly, so there is no second copy of these rules to drift from the page that
is actually served. Each case names the mutation it exists to kill — the state
grammar accepting lowercase, the private-range bounds slipping, an unescaped
value, or any part of the request's shape being read from the query instead of
from a literal.
