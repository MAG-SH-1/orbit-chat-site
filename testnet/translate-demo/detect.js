// Tiny language detector for Orbit Chat translator prototype.
// Script detection (kana / han / cyrillic / latin) + stop-word and letter profiles.
// No network access. Languages: en ru uk es de fr ja zh.
const WORDS = {
  en: "the be to of and a in that have i it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us is are was were has had did does hello thanks please yes where why how",
  es: "el la de que y a en un ser se no haber por con su para como estar tener le lo todo pero más hacer o poder decir este ir otro ese la si me ya ver porque dar cuando él muy sin vez mucho saber qué sobre mi alguno mismo yo también hasta año dos querer entre así primero desde grande eso ni nos llegar pasar tiempo ella sí día uno bien poco deber entonces poner cosa tanto hombre parecer nuestro tan donde ahora parte después vida quedar siempre creer hablar llevar dejar nada cada seguir menos nuevo encontrar algo solo decir hola gracias por favor buenos días cómo estás",
  de: "der die und in den von zu das mit sich des auf für ist im dem nicht ein die eine als auch es an werden aus er hat dass sie nach wird bei einer um am sind noch wie einem über einen so zum war haben nur oder aber vor zur bis mehr durch man sein wurde sei prozent hatte kann gegen vom können schon wenn habe seine mark ihre dann unter wir soll ich eines es zwei jahre diese dieser wieder keine uhr seiner worden und will zwischen im immer millionen fünf gibt alle muss ja danke bitte hallo guten tag",
  fr: "le la de et les des en un une du que est pour qui dans ce il au sur pas plus par je avec tout faire son se mais comme ou si leur y dire elle avant deux même prendre aussi celui bien où fois vous rien encore nouveau aller cela entre premier vouloir déjà grand mon me moins aucun lui temps très savoir falloir voir quelque notre dont où merci bonjour salut oui comment ça va s'il plaît",
  ru: "и в не на я быть он с что а по это она этот к но они мы как из у который то за свой весь год от так о для ты же все тот мочь вы человек такой его сказать только или ещё бы себя один как уже до время если сам когда другой вот говорить наш мой знать стать при чтобы дело жизнь кто первый очень новый день её нет ехать большой где потом рука даже ну ли если уже или быть привет спасибо пожалуйста да хорошо сейчас",
  uk: "і в не на я бути він з що а по це вона цей до але вони ми як із у який то за свій весь рік від так про для ти ж все той могти ви людина такий його сказати тільки або ще б себе один вже час якщо сам коли інший ось говорити наш мій знати стати щоб справа життя хто перший дуже новий день її немає великий де потім рука навіть чи привіт дякую будь ласка так добре зараз є це як що",
};
const W = {};
for (const [l, s] of Object.entries(WORDS)) W[l] = new Set(s.split(/\s+/));
const CHARS = { es: "ñ¿¡", de: "äöüß", fr: "àâçèêëîïôùûœ" };

export function detectLanguage(text) {
  const t = String(text || "");
  let kana = 0, han = 0, cyr = 0, lat = 0;
  for (const ch of t) {
    const c = ch.codePointAt(0);
    if ((c >= 0x3040 && c <= 0x30ff) || (c >= 0x31f0 && c <= 0x31ff)) kana++;
    else if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) han++;
    else if (c >= 0x0400 && c <= 0x052f) cyr++;
    else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0xc0 && c <= 0x24f)) lat++;
  }
  if (kana > 0 && kana + han >= cyr + lat) return { lang: "ja", confidence: 0.95 };
  if (han > 0 && han >= cyr + lat) return { lang: "zh", confidence: 0.9 };
  const words = t.toLowerCase().match(/[\p{L}'’-]+/gu) || [];
  const score = {};
  if (cyr > lat) {
    score.ru = 0; score.uk = 0;
    if (/[іїєґ]/.test(t.toLowerCase())) score.uk += 4;
    if (/[ыэъё]/.test(t.toLowerCase())) score.ru += 4;
    for (const w of words) { if (W.ru.has(w)) score.ru++; if (W.uk.has(w)) score.uk++; }
    const lang = score.uk > score.ru ? "uk" : "ru";
    return { lang, confidence: conf(score[lang], score[lang === "ru" ? "uk" : "ru"], words.length) };
  }
  for (const l of ["en", "es", "de", "fr"]) {
    score[l] = 0;
    for (const w of words) if (W[l].has(w)) score[l]++;
    for (const ch of CHARS[l] || "") if (t.toLowerCase().includes(ch)) score[l] += 2;
  }
  const sorted = Object.entries(score).sort((a, b) => b[1] - a[1]);
  return { lang: sorted[0][0], confidence: conf(sorted[0][1], sorted[1][1], words.length) };
}
function conf(best, second, n) {
  if (!best) return 0.2;
  return Math.min(0.99, 0.5 + 0.5 * (best - second) / Math.max(1, best));
}
