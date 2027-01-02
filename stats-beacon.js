"use strict";
/* XTT Stats beacon — anonymous counters only.
   Sends: service bucket (from hostname) + counter increments.
   Never sends: account, email, full URL, query string, page path.
   Respects Do Not Track. Self-contained copy of stats-core key logic so
   pages only need this one script tag. */
(function () {
  try {
    if (navigator.doNotTrack === "1" || window.doNotTrack === "1") return;
    var NS = "xtt57-stats-6stwj9kevmis0bt6";
    var API = "https://abacus.jasoncameron.dev/hit/" + NS + "/";
    function parts(fmt) {
      var p = new Intl.DateTimeFormat("en-GB", fmt).formatToParts(new Date());
      var o = {}; p.forEach(function (x) { o[x.type] = x.value; }); return o;
    }
    function dayKey() {
      var o = parts({ timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit", day: "2-digit" });
      return o.year + "-" + o.month + "-" + o.day;
    }
    function minuteKey() {
      var o = parts({ timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit",
        day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
      return o.year + "-" + o.month + "-" + o.day + "-" + o.hour + o.minute;
    }
    function service() {
      var h = location.hostname.toLowerCase();
      if (h === "xtt.one" || h === "www.xtt.one") return "home";
      var sub = h.slice(-8) === ".xtt.one" ? h.slice(0, -8) : "";
      return ["chat","docs","search","developer","accounts","download","stats","play","games"]
        .indexOf(sub) >= 0 ? sub : "other";
    }
    function hit(key) {
      fetch(API + encodeURIComponent(key), { keepalive: true, credentials: "omit" }).catch(function () {});
    }
    var day = dayKey(), svc = service();
    hit("views-total");
    hit("views-" + day);
    hit("views-" + svc + "-" + day);
    try {
      var uk = "xttstats.unique." + day;
      if (!localStorage.getItem(uk)) { localStorage.setItem(uk, "1"); hit("unique-" + day); }
    } catch (e) {}
    function heartbeat() {
      try {
        var mk = minuteKey(), sk = "xttstats.online." + mk;
        if (!sessionStorage.getItem(sk)) { sessionStorage.setItem(sk, "1"); hit("online-" + mk); }
      } catch (e) { hit("online-" + minuteKey()); }
    }
    heartbeat();
    setInterval(heartbeat, 45000);
  } catch (e) { /* stats must never break a page */ }
})();
