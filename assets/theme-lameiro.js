// Lameiro: Gruß im Banner nach der Uhrzeit an der Algarve (Bom dia / Boa tarde / Boa noite)
(function () {
  var el = document.getElementById("lm-gruss");
  if (!el) return;
  var h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Lisbon" }).format(new Date()));
  el.textContent = h >= 5 && h < 12 ? "Bom dia" : h >= 12 && h < 20 ? "Boa tarde" : "Boa noite";
})();
