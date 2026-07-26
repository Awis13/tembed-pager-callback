// Host tests for the page's parse-and-validate logic. `node test.js`.
//
// No dependencies, no build step, no browser. The functions under test are cut
// out of index.html verbatim between its two "testable core" markers and run
// here, so there is no second copy of the rules to drift from the shipped page:
// a test that passes is a test that passed against the file GitHub serves.
//
// Every case below names the mutation it kills. The page has no other tests and
// nothing about it is checked at deploy time, so a rule that is not here is a
// rule that can be broken silently.

"use strict";

var fs = require("fs");
var path = require("path");

var page = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
var BEGIN = "/* ===== testable core: begin";
var END = "/* ===== testable core: end";
var from = page.indexOf(BEGIN);
var to = page.indexOf(END);
if (from < 0 || to < 0 || to < from) {
    console.error("could not find the testable core markers in index.html");
    process.exit(1);
}
// Compiled rather than eval'd, so the extracted source gets a scope of its own
// and its `var CallbackCore` is handed back explicitly instead of leaking into
// this file by accident. The page's own "use strict" travels with it.
var CallbackCore = new Function(page.slice(from, to) + "\nreturn CallbackCore;")();
if (!CallbackCore || typeof CallbackCore.decide !== "function") {
    console.error("the extracted core did not define CallbackCore.decide");
    process.exit(1);
}

var failures = 0;
var checks = 0;

function check(name, condition, detail) {
    checks += 1;
    if (!condition) {
        failures += 1;
        console.error("FAIL  " + name + (detail ? "  -- " + detail : ""));
    }
}

function equal(name, actual, expected) {
    check(name, actual === expected, "expected " + JSON.stringify(expected) +
          ", got " + JSON.stringify(actual));
}

var NONCE = "AbCdEf0123456789";
function state(hexIp, hexPort) {
    return "1" + hexIp + hexPort + NONCE;
}
var GOOD = state("C0A8012A", "1F90");  // 192.168.1.42:8080

// ---- the happy path ---------------------------------------------------------

(function () {
    var v = CallbackCore.decide("AQD-a-code", GOOD, null);
    check("a well formed callback yields a link", v.ok, v.why);
    equal("the link is built from the parsed address", v.href,
          "http://192.168.1.42:8080/callback?code=AQD-a-code&state=" + GOOD);
    equal("what is shown is the address and not the code", v.shown,
          "http://192.168.1.42:8080/callback");
    check("the code is never in what is shown", v.shown.indexOf("AQD") < 0);
}());

// ---- the state grammar ------------------------------------------------------
//
// Kills widening STATE_RE's [0-9A-F] to include lowercase, and kills relaxing
// any of the three field widths. The device emits uppercase and exactly 29
// characters; accepting anything else here means accepting a state the device
// will then refuse, after the user has been all the way through Spotify.

(function () {
    var bad = {
        "lowercase hex in the address": state("c0a8012a", "1F90"),
        "lowercase hex in the port": state("C0A8012A", "1f90"),
        "a version this page does not know": "2" + "C0A8012A" + "1F90" + NONCE,
        "one character short": GOOD.slice(0, 28),
        "one character long": GOOD + "0",
        "a nonce with a dot in it": state("C0A8012A", "1F90").slice(0, 28) + ".",
        "a nonce with a tilde in it": state("C0A8012A", "1F90").slice(0, 28) + "~",
        "a separator between the fields": "1.C0A8012A.1F90." + NONCE,
        "nothing at all": ""
    };
    Object.keys(bad).forEach(function (why) {
        var v = CallbackCore.decide("AQD-a-code", bad[why], null);
        check("refused: " + why, v.ok === false);
        check("refused with a message: " + why, typeof v.why === "string" && v.why.length > 0);
    });
}());

// ---- the address check ------------------------------------------------------
//
// Kills widening `o[1] >= 16 && o[1] <= 31` in either direction -- the two
// cases immediately outside the block are the ones a `>= 0` or a missing upper
// bound would let through -- and kills dropping any of the three ranges.

(function () {
    var accepted = {
        "10/8 at the bottom": "0A000001",
        "10/8 at the top": "0AFFFFFE",
        "172.16/12 at the bottom": "AC100000",
        "172.16/12 at the top": "AC1FFFFF",
        "192.168/16": "C0A80001"
    };
    Object.keys(accepted).forEach(function (why) {
        var v = CallbackCore.decide("AQD-a-code", state(accepted[why], "1F90"), null);
        check("accepted: " + why, v.ok === true, v.why);
    });

    var refused = {
        "172.0.0.1, below the block": "AC000001",
        "172.15.255.255, one below the block": "AC0FFFFF",
        "172.32.0.0, one above the block": "AC200000",
        "192.169.1.1, one above the block": "C0A90101",
        "8.8.8.8, a public address": "08080808",
        "127.0.0.1, loopback": "7F000001",
        "169.254.1.1, a link-local address": "A9FE0101",
        "0.0.0.0": "00000000",
        "255.255.255.255, broadcast": "FFFFFFFF"
    };
    Object.keys(refused).forEach(function (why) {
        var v = CallbackCore.decide("AQD-a-code", state(refused[why], "1F90"), null);
        check("refused: " + why, v.ok === false);
    });
}());

// ---- the port ---------------------------------------------------------------

(function () {
    equal("port zero is refused",
          CallbackCore.decide("AQD-a-code", state("C0A8012A", "0000"), null).ok, false);
    var top = CallbackCore.decide("AQD-a-code", state("C0A8012A", "FFFF"), null);
    check("port 65535 is accepted", top.ok, top.why);
    equal("the port is read as hex, not decimal", top.shown,
          "http://192.168.1.42:65535/callback");
    var one = CallbackCore.decide("AQD-a-code", state("C0A8012A", "0001"), null);
    equal("port 1 is accepted and keeps no leading zeros", one.shown,
          "http://192.168.1.42:1/callback");
}());

// ---- nothing from the query escapes into the shape of the request -----------
//
// Kills dropping either encodeURIComponent, and kills reading the scheme, the
// host, the path or a parameter name from anywhere but the literals in the
// page. A code is opaque and provider-chosen: it is the one value an attacker
// would try to smuggle structure through.

(function () {
    var nasty = "a&b=c#d/../e?f";
    var v = CallbackCore.decide(nasty, GOOD, null);
    check("a code full of delimiters still yields a link", v.ok, v.why);
    equal("every delimiter in the code is escaped", v.href,
          "http://192.168.1.42:8080/callback?code=" + encodeURIComponent(nasty) +
          "&state=" + GOOD);
    check("the code cannot add a parameter", v.href.split("&").length === 2,
          v.href);
    check("the code cannot cut the path short", v.href.indexOf("/callback?code=") > 0);

    // A code shaped like a host cannot move where the tap goes.
    var hostish = CallbackCore.decide("//evil.example.com/", GOOD, null);
    check("a host-shaped code does not move the host",
          hostish.href.indexOf("http://192.168.1.42:8080/callback?code=") === 0, hostish.href);
    check("no link is ever built to another scheme",
          hostish.href.indexOf("https://") < 0 && hostish.href.indexOf("javascript:") < 0);

    // Both values here contain the letter 's' and the text "https", so any
    // mutation that consulted either one on its way to choosing a scheme, a
    // host or a path produces a different prefix. Kills reading any part of the
    // request's shape from the query rather than from the literals in the page.
    var sNonce = "https_AbCdEf0123";
    var sState = "1" + "C0A8012A" + "1F90" + sNonce;
    var smuggled = CallbackCore.decide("https://evil.example.com/x", sState, null);
    check("the scheme, host and path are literals", smuggled.ok, smuggled.why);
    equal("nothing in the query reaches the shape of the request", smuggled.href,
          "http://192.168.1.42:8080/callback?code=" +
          encodeURIComponent("https://evil.example.com/x") + "&state=" + sState);
    equal("the prefix is exactly the literal one",
          smuggled.href.indexOf("http://192.168.1.42:8080/callback?code="), 0);
    equal("and so is what is shown", smuggled.shown, "http://192.168.1.42:8080/callback");
}());

// ---- the values that must both be there -------------------------------------

(function () {
    equal("no code at all", CallbackCore.decide(null, GOOD, null).ok, false);
    equal("an empty code", CallbackCore.decide("", GOOD, null).ok, false);
    equal("no state at all", CallbackCore.decide("AQD-a-code", null, null).ok, false);
    equal("an empty state", CallbackCore.decide("AQD-a-code", "", null).ok, false);
    equal("neither", CallbackCore.decide(null, null, null).ok, false);
}());

// ---- Spotify's own refusal --------------------------------------------------
//
// Kills falling through to "the code is missing", which is true and useless
// when what actually happened is that the user pressed Cancel.

(function () {
    var v = CallbackCore.decide(null, GOOD, "access_denied");
    equal("a refusal is not a link", v.ok, false);
    check("a refusal names itself", v.why.indexOf("access_denied") > 0, v.why);

    // The error field is free text from the network. Kills dropping the
    // sanitiser: a control character in a line on screen, and an unbounded
    // string, are both things this page must not pass through.
    var nasty = CallbackCore.decide(null, GOOD, "bad\r\ninjected");
    check("control characters are replaced", nasty.why.indexOf("bad??injected") > 0, nasty.why);
    var long = CallbackCore.decide(null, GOOD, new Array(200).join("x"));
    check("the error is capped", long.why.length < 120, String(long.why.length));

    // An error wins over a code, so a link is never built for a refused
    // request even if something appended one.
    equal("an error beats a code", CallbackCore.decide("AQD-a-code", GOOD, "access_denied").ok,
          false);
}());

// ---- the code never reaches anything the page displays ----------------------

(function () {
    var v = CallbackCore.decide("AQD-a-very-secret-code", GOOD, null);
    check("the shown address holds no part of the code",
          v.shown.indexOf("AQD") < 0 && v.shown.indexOf("secret") < 0, v.shown);
    check("nothing but href carries the code",
          Object.keys(v).filter(function (k) {
              return typeof v[k] === "string" && v[k].indexOf("AQD") >= 0;
          }).join(",") === "href");
}());

if (failures > 0) {
    console.error("\n" + failures + " of " + checks + " checks failed");
    process.exit(1);
}
console.log(checks + " checks passed");
