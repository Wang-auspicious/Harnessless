// Claude Desktop 6.28899.6.0. Static shell-label, output, ANSI and diff functions.
// ion-dist.asar/assets/v1/shared-0-D23kmOCB.js
function rp(e3) {
  let t3, n3 = false;
  return () => (n3 ||= (t3 = e3(), true), t3);
}
function WC(e3) {
  return typeof e3 == "object" && !!e3 && !Array.isArray(e3);
}
var Gz = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\uFFFC\u{1D159}\u{13441}\u{13442}\u{16910}\u{16FE4}\uFDD0-\uFDEF\uFFFE\uFFFF\u{1FFFE}\u{1FFFF}\u{2FFFE}\u{2FFFF}\u{3FFFE}\u{3FFFF}\u{4FFFE}\u{4FFFF}\u{5FFFE}\u{5FFFF}\u{6FFFE}\u{6FFFF}\u{7FFFE}\u{7FFFF}\u{8FFFE}\u{8FFFF}\u{9FFFE}\u{9FFFF}\u{AFFFE}\u{AFFFF}\u{BFFFE}\u{BFFFF}\u{CFFFE}\u{CFFFF}\u{DFFFE}\u{DFFFF}\u{EFFFE}\u{EFFFF}\u{FFFFE}\u{FFFFF}\u{10FFFE}\u{10FFFF}]/u;
var Kz = Object.freeze([10240, 65532, 119129, 78913, 78914, 92432, 94180]);
var qz = Kz.map((e3) => `\\u{${e3.toString(16)}}`).join("");

// ion-dist.asar/assets/v1/shared-206-DmJmFrn0.js
var RL = "(?<![A-Za-z0-9_-])";
var zL = [String.raw`\\[bfnrt]`, String.raw`\\x[0-9A-Fa-f]{2}`, String.raw`\\u[0-9A-Fa-f]{4}`, "%[0-9A-Fa-f]{2}", "%25[0-9A-Fa-f]{2}"];
var BL = "\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000";
var VL = `\\t\\v\\f\\r\\n\\u2028\\u2029 ${BL}`;
var HL = `[${VL}]*`;
var UL = "-{4,5}";
var WL = `[ \\t${BL}]*`;
var GL = RegExp(`PRIVATE${HL}KEY(?:${HL}BLOCK)?${WL}${UL}`);
var KL = RegExp(`${UL}${WL}BEGIN[A-Z0-9${VL}]*${GL.source}`);
var qL = RegExp(`${UL}${WL}END[A-Z0-9${VL}]*${GL.source}`);
var JL = "(?![A-Za-z0-9_-]*----BEGIN)";
var YL = `eyJ[A-Za-z0-9_-]{10,}\\.(?:${JL}[A-Za-z0-9_-]*\\.(?!-?eyJ)${JL}[A-Za-z0-9_-]{10,}\\.(?!-?eyJ)${JL}[A-Za-z0-9_-]{10,}\\.(?!-?eyJ)(?:[A-Za-z0-9_]|-(?!---)){10,64}(?:(?![A-Za-z0-9_-]*----)[A-Za-z0-9_-]*)?|eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,})`;
var XL = [{ id: "anthropic", inWord: true, regex: RegExp(`${RL}sk-ant-[A-Za-z0-9_-]{20,}`), trigger: "sk-ant-" }, { id: "openai_proj", inWord: true, regex: RegExp(`${RL}sk-(?:proj|svcacct|admin|None)-[A-Za-z0-9_-]{20,}`), trigger: "sk-(?:proj|svcacct|admin|None)-" }, { id: "openai", regex: RegExp(`${RL}sk-[A-Za-z0-9]{20,}`), trigger: "sk-[A-Za-z0-9]{20}" }, { id: "github", inWord: true, regex: RegExp(`${RL}(?:(?:gh[opsu]_|github_pat_)[A-Za-z0-9_]{20,}|ghr_[A-Za-z0-9]{20,})`), trigger: "gh[oprsu]_|github_pat_" }, { id: "aws", inWord: true, regex: RegExp(`${RL}AKIA[A-Z0-9]{16}`), trigger: "AKIA" }, { id: "slack", inWord: true, regex: RegExp(`${RL}(?:xox[abceprs]-[A-Za-z0-9-]{10,}|xapp-[0-9]-[A-Z0-9]{1,20}-[0-9]{1,20}-[A-Za-z0-9]{10,})`), trigger: "xox[abceprs]-|xapp-[0-9]-" }, { id: "google", inWord: true, regex: RegExp(`${RL}AIza[A-Za-z0-9_-]{35}`), trigger: "AIza" }, { id: "stripe", inWord: true, regex: RegExp(`${RL}(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}`), trigger: "[sr]k_(?:live|test)_[A-Za-z0-9]{20}" }, { id: "stripe_webhook", inWord: true, regex: RegExp(`${RL}whsec_[A-Za-z0-9]{20,}`), trigger: "whsec_[A-Za-z0-9]{20}" }, { id: "age", inWord: true, regex: RegExp(`${RL}AGE-SECRET-KEY-1[02-9AC-HJ-NP-Z]{58}`), trigger: "AGE-SECRET-KEY-1" }, { id: "gitlab", inWord: true, regex: RegExp(`${RL}gl(?:pat|dt)-[A-Za-z0-9_-]{20,}`), trigger: "gl(?:pat|dt)-" }, { id: "npm", inWord: true, regex: RegExp(`${RL}npm_[A-Za-z0-9]{36,}`), trigger: "npm_[A-Za-z0-9]{36}" }, { id: "jwt", regex: RegExp(`${RL}${YL}`), trigger: "\\.eyJ|(?:^|[^A-Za-z0-9_-])-?eyJ[A-Za-z0-9_-]{10,}\\." }, { id: "private_key", regex: RegExp(`${KL.source}[A-Za-z0-9+/=$\\\\\\r\\n\\u2028\\u2029${BL}]{0,5000}?${qL.source}`), trigger: GL.source }];
var ZL = XL.map((e3) => `(?:${e3.regex.source})`).join("|");
var QL = XL.filter(({ regex: e3 }) => e3.source.startsWith(RL)).map(({ regex: e3 }) => `(?:${e3.source.slice(18)})`);
var $L = `(?<=${RL}-)(?:${QL.join("|")})`;
var eR = `(?<=\\.)(?=(${YL}))`;
var tR = /(?<!-)-{4,}(?=BEGIN|END|$)|PRIVATE/;
var nR = `${`(?<![^0-9_-]${zL.map((e3) => `(?<!${e3})`).join("")})`}(?:${XL.filter((e3) => e3.inWord === true && e3.regex.source.startsWith(RL)).map((e3) => e3.regex.source.slice(18)).join("|")})|(?:${zL.join("|")})(?<jwt>${YL})`;
var rR = new RegExp(XL.map((e3) => `(?:${e3.trigger})`).join("|"));
var iR = rp(() => RegExp(`(?:${zL.join("|")})eyJ[A-Za-z0-9_-]{10,}\\.`));
var aR = (e3) => rR.test(e3) || e3.includes("eyJ") && iR().test(e3);
function oR() {
  return new RegExp(ZL, "g");
}
function* sR(e3, t3, n3) {
  for (let t4 of e3.matchAll(oR())) yield { index: t4.index, value: t4[0] };
  for (let t4 of e3.matchAll(new RegExp($L, "g"))) {
    let e4 = t4[0].search(/(?<!-)-{4,}(?=BEGIN|END|$)/);
    yield { index: t4.index, value: e4 < 0 ? t4[0] : t4[0].slice(0, e4) };
  }
  let r2 = -1, i2 = -1, a4 = -1;
  for (let o4 of e3.matchAll(new RegExp(nR, "g"))) {
    let s4 = o4.groups?.jwt ?? o4[0], c4 = o4.index + o4[0].length - s4.length, l3 = o4.index + o4[0].length;
    if (l3 > r2) {
      r2 = SR(e3, l3), i2 = -1;
      for (let n4 = c4; n4 < r2; n4++) {
        let a5 = e3.charCodeAt(n4) === 80 ? CR(e3, n4, "PRIVATE") : -1;
        a5 >= 0 && a5 <= r2 && OR(e3, a5, t3) && (i2 = n4);
      }
    }
    let u3 = false;
    if (!t3 && r2 >= e3.length && (l3 > a4 && (a4 = DR(e3, l3)), u3 = o4.index - ER >= e3.length - 8192 || a4 >= e3.length), i2 >= c4 || u3) continue;
    let d4 = AR(e3, c4, l3, kR(e3, c4, n3));
    yield { index: c4, value: e3.slice(c4, d4), added: true };
  }
  if (e3.includes(".eyJ")) for (let n4 of e3.matchAll(new RegExp(eR, "g"))) {
    let r3 = e3.codePointAt(n4.index + n4[1].length), i3 = r3 === void 0 ? "" : String.fromCodePoint(r3);
    (i3 === "" ? t3 : !yR.test(i3) && !(fR.test(i3) && uR(i3))) && !tR.test(n4[1]) && (yield { index: n4.index, value: n4[1] });
  }
}
function cR(e3) {
  return XL.find((t3) => t3.regex.test(e3));
}
var lR = rp(() => new RegExp(String.raw`(?![\t\n\r])${Gz.source}|[\p{M}\p{Co}\p{Cn}]`, "u"));
function uR(e3) {
  return lR().test(e3);
}
var dR = rp(() => RegExp(`(?:${lR().source}){1,65536}`, "gu"));
var fR = /[^\t\n\r\x20-\x7E]/;
var pR = /[\u0100-\uffff]/;
var mR = Array(4352).fill(void 0);
function hR(e3) {
  let t3 = mR[e3];
  if (t3 === void 0) {
    t3 = new Uint8Array(256);
    let n3 = [];
    for (let t4 = 0; t4 < 256; t4++) n3.push(e3 << 8 | t4);
    let r2 = e3 > 255 ? 2 : 1, { source: i2, flags: a4 } = lR(), o4 = new RegExp(i2, a4.includes("g") ? a4 : `g${a4}`);
    for (let e4 of String.fromCodePoint(...n3).matchAll(o4)) t3[e4.index >> r2 - 1] = 1;
    mR[e3] = t3;
  }
  return t3;
}
function gR(e3) {
  let t3 = fR.exec(e3);
  if (t3 === null) return false;
  if (!pR.test(e3)) return lR().test(e3);
  let n3 = 0;
  for (let r2 = t3.index; r2 < e3.length; r2++) {
    let t4 = e3.codePointAt(r2) ?? 0, i2 = mR[t4 >> 8];
    if (i2 === void 0) {
      if (n3 === 8) return lR().test(e3.slice(r2));
      n3 += 1, i2 = hR(t4 >> 8);
    }
    if (i2[t4 & 255] === 1) return true;
    t4 > 65535 && r2++;
  }
  return false;
}
var _R = RegExp(`^(?:${QL.concat(KL.source).join("|")})`);
var vR = /^eyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*){0,2}$/;
var yR = /[A-Za-z0-9_-]/;
var bR = /(?:[A-Za-z0-9_]|(?<=[A-Za-z0-9_])-(?=[A-Za-z0-9_]))*/y;
var xR = RegExp(`[${VL}]`);
function SR(e3, t3) {
  let n3 = true, r2 = t3;
  for (; r2 < e3.length; ) {
    let t4 = e3.codePointAt(r2) ?? 0;
    if (t4 >= 65 && t4 <= 90 || t4 >= 48 && t4 <= 57 || n3 && (t4 >= 97 && t4 <= 122 || t4 === 95 || t4 === 45)) {
      r2 += 1;
      continue;
    }
    let i2 = String.fromCodePoint(t4), a4 = uR(i2);
    if (!a4 && !xR.test(i2)) break;
    n3 &&= a4, r2 += i2.length;
  }
  return r2;
}
function CR(e3, t3, n3) {
  let r2 = t3;
  for (let t4 = 0; t4 < n3.length; t4++) {
    for (; t4 > 0 && r2 < e3.length; ) {
      let t5 = String.fromCodePoint(e3.codePointAt(r2) ?? 0);
      if (!fR.test(t5) || !uR(t5)) break;
      r2 += t5.length;
    }
    if (e3[r2] !== n3[t4]) return -1;
    r2 += 1;
  }
  return r2;
}
var wR = RegExp(`^[${VL}]*KEY(?:[${VL}]*BLOCK)?${WL}-{4}`);
var TR = RegExp(`^[${VL}]*(?:K|KE|KEY[${VL}]*(?:B|BL|BLO|BLOC|BLOCK)?${WL}-{0,3})?$`);
var ER = 6;
function DR(e3, t3) {
  return bR.lastIndex = t3, bR.exec(e3), bR.lastIndex;
}
function OR(e3, t3, n3) {
  let r2 = e3.slice(t3, t3 + 64).replace(dR(), "");
  return wR.test(r2) || (!n3 || t3 + 64 < e3.length) && TR.test(r2);
}
function kR(e3, t3, n3) {
  let r2 = t3;
  for (; r2 > 0 && t3 - r2 < 15; ) {
    if ((e3.charCodeAt(r2 - 1) !== 45 || e3[r2 - 2] === "-" || e3[r2] === "-") && !/[A-Za-z0-9_]/.test(e3[r2 - 1]) && !fR.test(e3[r2 - 1])) return false;
    --r2;
  }
  return t3 - r2 >= 15 || !n3;
}
function AR(e3, t3, n3, r2 = false) {
  for (let i2 = t3; i2 < n3; i2++) {
    if (e3[i2] !== "-") continue;
    let t4 = 0, n4 = i2;
    for (; n4 < e3.length; ) {
      let r3 = e3.codePointAt(n4) ?? 0;
      if (e3[n4] === "-") t4++;
      else if (!uR(String.fromCodePoint(r3))) break;
      n4 += r3 > 65535 ? 2 : 1;
    }
    if (t4 >= 4 && (r2 || !yR.test(e3[n4] ?? "") || CR(e3, n4, "BEGIN") >= 0 || CR(e3, n4, "END") >= 0)) return i2;
    i2 = n4 - 1;
  }
  return n3;
}
function jR(e3, t3) {
  let n3 = 0, r2 = [], i2 = [], a4 = 0, o4 = 0;
  return { shadow: e3.replace(dR(), (s4, c4) => {
    let l3 = c4 - n3;
    n3 += s4.length;
    let u3 = t3 !== void 0 && c4 > 0 && yR.test(e3[c4 - 1]) ? t3.slice(l3, l3 + 512) : void 0, d4 = u3 !== void 0 && (_R.test(u3) || u3.length === 512 && vR.test(u3)) ? "\0" : "";
    return o4 += d4.length, r2.push(c4 - a4 + d4.length), a4 += s4.length - d4.length, i2.push(a4), d4;
  }), edges: o4, toRaw: (e4) => {
    let t4 = 0, n4 = r2.length;
    for (; t4 < n4; ) {
      let i3 = t4 + n4 >>> 1;
      r2[i3] <= e4 ? t4 = i3 + 1 : n4 = i3;
    }
    return t4 === 0 ? e4 : e4 + i2[t4 - 1];
  } };
}
function MR(e3) {
  return UR(e3).map(({ added: e4, ...t3 }) => t3);
}
function LR(e3, t3, n3 = true) {
  if (e3.length > 262144) return [];
  let r2 = [], i2 = (e4, t4, n4, i3 = false) => {
    r2.push({ start: e4, end: t4, patternId: cR(n4)?.id ?? "unknown", added: i3 });
  };
  if (aR(e3)) for (let r3 of sR(e3, t3, n3)) i2(r3.index, r3.index + r3.value.length, r3.value, r3.added);
  if (gR(e3)) {
    let r3 = (r4) => {
      let { shadow: a5, edges: o5, toRaw: s5 } = jR(e3, r4);
      if ((r4 === void 0 || o5 !== 0) && aR(a5)) for (let e4 of sR(a5, t3, n3)) i2(s5(e4.index), s5(e4.index + e4.value.length - 1) + 1, e4.value, e4.added);
      return a5;
    };
    r3(r3());
  }
  r2.sort((e4, t4) => e4.start - t4.start);
  let a4 = [], o4 = (e4, t4) => {
    e4.added && t4 > e4.start && (e4.inner = Math.min(e4.inner ?? t4, t4));
  };
  for (let e4 of r2) {
    let t4 = a4[a4.length - 1];
    t4 !== void 0 && e4.start < t4.end ? (o4(t4, e4.start), t4.end = Math.max(t4.end, e4.end)) : a4.push({ ...e4 });
  }
  let s4 = [], c4 = 0;
  for (let t4 of a4) {
    let n4 = s4[s4.length - 1];
    n4 !== void 0 && t4.start < c4 ? (o4(n4, t4.start), n4.end = t4.end) : (n4 !== void 0 && (n4.end = Math.max(n4.end, c4)), s4.push(t4));
    let r3 = s4[s4.length - 1];
    r3.patternId === "private_key" ? c4 = r3.end : r3.end >= c4 && (bR.lastIndex = r3.end, c4 = r3.end + (bR.exec(e3)?.[0].length ?? 0));
  }
  let l3 = s4[s4.length - 1];
  return l3 !== void 0 && (l3.end = Math.max(l3.end, c4)), s4.map(({ start: t4, end: n4, patternId: r3, added: i3, inner: a5 }) => ({ start: t4, end: n4, value: e3.slice(t4, n4), patternId: r3, added: i3, ...a5 === void 0 ? {} : { keep: a5 - t4 } }));
}
var RR = /^[^-]*(?:-[^A-Za-z0-9]*)?$/;
function zR(e3) {
  let t3 = lR(), n3 = 0;
  for (let r2 = 10; r2 < e3.length; ) {
    let i2 = String.fromCodePoint(e3.codePointAt(r2) ?? 0);
    if (i2 === "-") {
      if (n3 += 1, n3 === 5) return r2 + 1;
    } else if (!t3.test(i2)) {
      if (n3 === 4) return r2;
      n3 = 0;
    }
    r2 += i2.length;
  }
  return -1;
}
function BR(e3) {
  return e3.includes(`
`) ? e3.split(`
`).map((e4) => "\u2022".repeat(e4.length)).join(`
`) : "\u2022".repeat(e3.length);
}
function VR(e3, t3 = 1 / 0) {
  let n3 = Math.max(0, t3);
  if (e3.startsWith("-----BEGIN")) {
    let t4 = e3.lastIndexOf("-----END"), n4 = t4 >= 0 && RR.test(e3.slice(t4 + 8)) ? t4 : e3.length, r3 = zR(e3), i3 = r3 >= 0 && r3 <= n4 ? r3 : 10;
    return GR(e3.slice(0, i3)) + BR(e3.slice(i3, n4)) + GR(e3.slice(n4));
  }
  if (!lR().test(e3)) {
    if (e3.length <= 12) return BR(e3);
    let t4 = Math.min(8, n3);
    return e3.slice(0, t4) + BR(e3.slice(t4));
  }
  let r2 = lR(), i2 = 0, a4 = 0, o4 = 0;
  for (let t4 = 0; t4 < e3.length; ) {
    let s5 = String.fromCodePoint(e3.codePointAt(t4) ?? 0);
    t4 += s5.length, r2.test(s5) || (i2 += 1, i2 === 8 && (a4 = t4)), t4 <= n3 && (o4 = t4);
  }
  if (i2 <= 12) return BR(e3);
  let s4 = Math.min(a4, o4);
  return e3.slice(0, s4) + BR(e3.slice(s4));
}
function HR(e3, t3, n3) {
  if (t3.length === 0) return e3;
  let r2 = "", i2 = 0;
  for (let a4 of t3) r2 += e3.slice(i2, a4.start) + n3(a4.value, a4.keep), i2 = a4.end;
  return r2 + e3.slice(i2);
}
function UR(e3) {
  if (e3.length <= 262144) return LR(e3, true);
  let t3 = [];
  for (let n4 = 0; n4 < e3.length; n4 += 253952) for (let r2 of LR(e3.slice(n4, n4 + 262144), n4 + 262144 >= e3.length, n4 === 0)) t3.push({ patternId: r2.patternId, value: r2.value, start: n4 + r2.start, end: n4 + r2.end, added: r2.added, ...r2.keep === void 0 ? {} : { keep: r2.keep } });
  t3.sort((e4, t4) => e4.start - t4.start || Number(e4.added) - Number(t4.added) || e4.end - t4.end);
  let n3 = [];
  for (let r2 of t3) {
    let t4 = n3[n3.length - 1], i2 = r2.added && r2.start === t4?.end && t4.patternId === "private_key";
    t4 !== void 0 && r2.start <= t4.end && !i2 ? r2.end > t4.end && (t4.end = r2.end, t4.value = e3.slice(t4.start, t4.end)) : n3.push({ ...r2 });
  }
  return n3;
}
function WR(e3, t3) {
  return HR(e3, UR(e3), t3);
}
function GR(e3) {
  return WR(e3, VR);
}
var cz = rp(() => /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]|\p{Default_Ignorable_Code_Point}|\p{Cf}/u);
var fz = rp(() => /([0-9#*]\ufe0f\u20e3(?![\p{Mn}\p{Me}]))|[\p{Bidi_Control}\u{E0000}-\u{E01EF}\u0334-\u0338\u20d0-\u20ff\p{Me}]|(?=[\p{Default_Ignorable_Code_Point}\p{Cf}])[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefe\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]|[\p{Default_Ignorable_Code_Point}\p{Cf}]{3,}|[\p{Mn}\p{Me}]{4,}/gu);
var pz = rp(() => /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu);
var mz = rp(() => RegExp(`(?!\\ufe0f\\u20e3)${pz().source}`, "gu"));
var hz = `(?:[^\\P{Zs} ]|[${qz}])`;
var gz = rp(() => RegExp(`${hz}(?:[\\t \\p{Default_Ignorable_Code_Point}\\p{Cf}\\p{Mn}\\p{Me}]*${hz}){2,}[\\p{Mn}\\p{Me}]*`, "gu"));
var _z = rp(() => /[^\s\u2800\uFFFC\u{1D159}\u{13441}\u{13442}\u{16910}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Mn}\p{Me}]/u);
var vz = /[^\n\r\u0085\u2028\u2029]+/g;
function yz(e3) {
  return Array.from(e3, (e4) => e4 === " " || e4 === "	" ? e4 : Dz(e4)).join("");
}
function bz(e3) {
  return _z().test(e3) ? e3.replace(gz(), yz) : e3;
}
function xz(e3, t3 = () => false) {
  return e3.replace(fz(), (n3, r2, i2) => r2 ?? (t3(n3, e3.charAt(i2 - 1)) ? n3 : Dz(n3)));
}
function Sz(e3) {
  let t3 = xz(e3);
  return ((t3.match(mz())?.length ?? 0) > 16 ? t3.replace(mz(), Dz) : t3).replace(vz, bz);
}
function Dz(e3) {
  return Array.from(e3, (e4) => `[U+${e4.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}]`).join("");
}

// ion-dist.asar/assets/v1/shared-3-DXaNyrR2.js
function cc(e3) {
  if (typeof e3 != "string" || !e3.includes("<")) return e3;
  let t3 = /[A-Za-z0-9_-]/, n3 = -1, r2 = false;
  return e3.replace(uc, (e4, i2, a4) => (i2 !== n3 && (r2 = i2 > 0 && t3.test(a4[i2 - 1])), n3 = i2 + e4.length, r2 && n3 < a4.length && t3.test(a4[n3]) ? "\u2060" : ""));
}
var uc = /<cc-memory(?:\s+filenames="[^"<>]*")?\s*>|<\/cc-memory\s*>/g;

// ion-dist.asar/assets/v1/vendor-all-1-BocQA2O8.js
function Zt(e3) {
  return e3;
}

// ion-dist.asar/assets/v1/c06cf64bb-S1SEvHUX.js
function ym(e3, t3) {
  if (t3.length === 0) return e3;
  let n3 = t3.join(`
`);
  return e3 === n3 ? "" : e3.endsWith(`
${n3}`) ? e3.slice(0, e3.length - n3.length - 1) : void 0;
}

// ion-dist.asar/assets/v1/c8464a333-C3J8DcGX.js
var Pt = ["ghRateLimitHint", "staleReadFileStateHint", "triggeredNote", "memoryLimitNote", "tailInputNote"];

// ion-dist.asar/assets/v1/c966e2bd9-DI0A1G_3.js
var e = /\x1b(?:\[[0-9:;<=>?]*[ -/]*[@-~]|[\]P^_Xk][^\x07\x1b]*(?:\x07|\x1b\\)?|[ -/]*[0-OQ-WYZ\\`a-jl-~])/g;
var t = new RegExp(String.raw`\x1b\[([0-9:;<=>?]*)[ -/]*[mK]`, "g");
var n = new RegExp(String.raw`\x1b([^\x1b]?)`, "gsu");
function a(t3) {
  return e.lastIndex = 0, e.test(t3);
}
var o = /^[\s\u2500-\u259f\ue0a4-\ue0d6]+$/;
var s = ["#4d4d4c", "#c82829", "#718c00", "#eab700", "#4271ae", "#8959a8", "#3e999f", "#d6d6d6", "#8e908c", "#f5871f", "#a2bd40", "#f0c674", "#6ca4e0", "#b777db", "#6bc8cd", "#ffffff"];
function c(e3) {
  return typeof e3 == "number" ? s[e3] : e3;
}
function l(...[e3, t3]) {
  return { color: c(e3), backgroundColor: c(t3) };
}
function u(e3) {
  if (e3 < 0 || e3 > 255) return;
  if (e3 < 16) return e3;
  if (e3 < 232) {
    let t4 = e3 - 16, n3 = Math.floor(t4 / 36), r2 = Math.floor(t4 % 36 / 6), i2 = t4 % 6, a4 = (e4) => (e4 === 0 ? 0 : 55 + e4 * 40).toString(16).padStart(2, "0");
    return `#${a4(n3)}${a4(r2)}${a4(i2)}`;
  }
  let t3 = (8 + (e3 - 232) * 10).toString(16).padStart(2, "0");
  return `#${t3}${t3}${t3}`;
}
function d(e3, t3) {
  let n3 = { ...t3 }, r2 = 0;
  for (; r2 < e3.length; ) {
    let t4 = e3[r2];
    switch (t4) {
      case 0:
        n3 = {};
        break;
      case 1:
        n3.bold = true;
        break;
      case 2:
        n3.dim = true;
        break;
      case 3:
        n3.italic = true;
        break;
      case 4:
        n3.underline = true;
        break;
      case 7:
        n3.inverse = true;
        break;
      case 9:
        n3.strikethrough = true;
        break;
      case 22:
        n3.bold = false, n3.dim = false;
        break;
      case 23:
        n3.italic = false;
        break;
      case 24:
        n3.underline = false;
        break;
      case 27:
        n3.inverse = false;
        break;
      case 29:
        n3.strikethrough = false;
        break;
      case 39:
        delete n3.fg;
        break;
      case 49:
        delete n3.bg;
        break;
      default:
        if (t4 >= 30 && t4 <= 37) n3.fg = t4 - 30;
        else if (t4 >= 40 && t4 <= 47) n3.bg = t4 - 40;
        else if (t4 >= 90 && t4 <= 97) n3.fg = t4 - 90 + 8;
        else if (t4 >= 100 && t4 <= 107) n3.bg = t4 - 100 + 8;
        else if (t4 === 38) {
          if (e3[r2 + 1] === 5 && r2 + 2 < e3.length) n3.fg = u(e3[r2 + 2] ?? 0), r2 += 2;
          else if (e3[r2 + 1] === 2 && r2 + 4 < e3.length) {
            let t5 = (e3[r2 + 2] ?? 0).toString(16).padStart(2, "0"), i2 = (e3[r2 + 3] ?? 0).toString(16).padStart(2, "0"), a4 = (e3[r2 + 4] ?? 0).toString(16).padStart(2, "0");
            n3.fg = `#${t5}${i2}${a4}`, r2 += 4;
          }
        } else if (t4 === 48) {
          if (e3[r2 + 1] === 5 && r2 + 2 < e3.length) n3.bg = u(e3[r2 + 2] ?? 0), r2 += 2;
          else if (e3[r2 + 1] === 2 && r2 + 4 < e3.length) {
            let t5 = (e3[r2 + 2] ?? 0).toString(16).padStart(2, "0"), i2 = (e3[r2 + 3] ?? 0).toString(16).padStart(2, "0"), a4 = (e3[r2 + 4] ?? 0).toString(16).padStart(2, "0");
            n3.bg = `#${t5}${i2}${a4}`, r2 += 4;
          }
        }
    }
    r2++;
  }
  return n3;
}
var f = /^[0-9;]*$/;
function p(t3) {
  let n3 = [], r2 = {}, i2 = 0;
  e.lastIndex = 0;
  let a4;
  for (; (a4 = e.exec(t3)) !== null; ) {
    if (a4.index > i2) {
      let e4 = t3.slice(i2, a4.index);
      e4 && n3.push({ text: e4, style: r2 });
    }
    i2 = a4.index + a4[0].length;
    let e3 = a4[0], o4 = e3.slice(2, -1);
    e3.startsWith("\x1B[") && e3.endsWith("m") && f.test(o4) && (r2 = d(o4 === "" ? [0] : o4.split(";").map((e4) => parseInt(e4, 10) || 0), r2));
  }
  if (i2 < t3.length) {
    let e3 = t3.slice(i2);
    e3 && n3.push({ text: e3, style: r2 });
  }
  return n3;
}
function m(e3, t3 = l, n3 = "") {
  let r2 = {}, i2 = false;
  e3.bold && (r2.fontWeight = "bold", r2.fontVariationSettings = "normal", i2 = true), e3.dim && (r2.opacity = 0.7, i2 = true), e3.italic && (r2.fontStyle = "italic", i2 = true), e3.underline && (r2.textDecoration = "underline", i2 = true), e3.strikethrough && (r2.textDecoration = e3.underline ? "underline line-through" : "line-through", i2 = true);
  let a4 = o.test(n3), { color: s4, backgroundColor: c4 } = e3.inverse ? t3(e3.bg, e3.fg ?? "CanvasText", a4) : t3(e3.fg, e3.bg, a4), u3 = s4 ?? (e3.inverse ? "Canvas" : void 0);
  return u3 && (r2.color = u3, i2 = true), c4 && (r2.backgroundColor = c4, i2 = true), i2 ? r2 : void 0;
}

// ion-dist.asar/assets/v1/c62da1b56-27dKqSPq.js
function a2(e3) {
  return e3.replace(e, "");
}
function o2(e3) {
  return e3 === "Bash" || e3 === "PowerShell";
}
function s2(e3) {
  let t3 = e3.trimStart();
  if (t3.length > 262144 || !t3.startsWith('{"resultType":"task"')) return null;
  let n3;
  try {
    n3 = JSON.parse(t3);
  } catch {
    return null;
  }
  if (!c2(n3) || n3.resultType !== "task" || typeof n3.taskId != "string" || typeof n3.status != "string" || typeof n3.statusMessage != "string") return null;
  let r2 = n3.taskId, i2 = n3.statusMessage;
  return !i2.includes(`with ID: ${r2}.`) && !i2.includes(`(ID: ${r2})`) ? null : { taskId: r2, status: n3.status, statusMessage: i2 };
}
function c2(e3) {
  return !!e3 && typeof e3 == "object";
}
var d2 = /^[ \t]*Command (?:(?:running in background|was manually backgrounded by user) with ID: ([^\s.]+)|(?:did not complete within its \d+s timeout and )?was moved to the background \(ID: ([^\s.)]+)\)[^.\n\r\u2028\u2029]*)\. Output is being written to: ([^\n]+)/gm;
function f2(e3, t3) {
  let n3 = s2(e3), r2 = n3 ? n3.statusMessage : e3, i2 = n3 ? n3.taskId : t3, a4 = Array.from((i2 === void 0 ? r2.slice(0, 1024) : r2).matchAll(d2)), o4 = i2 === void 0 ? a4.find((e4) => r2.slice(0, e4.index).trim() === "") : a4.findLast((e4) => (e4[1] ?? e4[2]) === i2);
  return o4 ? { match: o4, prose: r2, vouched: i2 !== void 0 } : null;
}
function p2(e3, t3) {
  let n3 = f2(e3, t3);
  if (!n3) return null;
  let r2 = n3.match, i2 = r2[1] ?? r2[2], a4 = r2[3];
  for (let e4 of [". You will be notified", ". If it exits while", ". If it is still running", ". Its result is delivered", ". When it finishes", ". This session takes", ". If you still need"]) {
    let t4 = a4.indexOf(e4);
    t4 !== -1 && (a4 = a4.slice(0, t4));
  }
  return a4 = a4.trimEnd(), a4.endsWith(".") && (a4 = a4.slice(0, -1)), { taskId: i2, path: a4 };
}
function m2(e3, t3) {
  return h(e3) ? g(e3.backgroundTaskId) !== void 0 : t3 !== void 0 && p2(t3) !== null;
}
function h(e3) {
  return !!e3 && typeof e3 == "object";
}
function g(e3) {
  return typeof e3 == "string" && e3 ? e3 : void 0;
}

// ion-dist.asar/assets/v1/cd22e5abd-CAtNWbC3.js
var je = /^<persisted-output>\n([\s\S]*?\n)<\/persisted-output>/;
function Me(e3) {
  return e3.startsWith(`<persisted-output>
`) ? e3.replace(je, "$1") : e3;
}

// ion-dist.asar/assets/v1/shared-25-DapkFWlH.js
function Ep(e3, t3) {
  let n3 = "";
  for (let r2 = 0; r2 < e3.length; r2++) {
    let i2 = e3.charCodeAt(r2), a4 = r2 + 1 < e3.length ? e3.charCodeAt(r2 + 1) : 0;
    i2 >= 55296 && i2 <= 56319 && a4 >= 56320 && a4 <= 57343 ? (n3 += e3.slice(r2, r2 + 2), r2++) : n3 += i2 >= 55296 && i2 <= 57343 ? t3 : e3.charAt(r2);
  }
  return n3;
}
function Dp(e3) {
  let t3 = e3.isWellFormed;
  if (typeof t3 == "function") return t3.call(e3);
  for (let t4 = 0; t4 < e3.length; t4++) {
    let n3 = e3.charCodeAt(t4);
    if (n3 >= 55296 && n3 <= 56319) {
      let n4 = t4 + 1 < e3.length ? e3.charCodeAt(t4 + 1) : 0;
      if (n4 < 56320 || n4 > 57343) return false;
      t4++;
    } else if (n3 >= 56320 && n3 <= 57343) return false;
  }
  return true;
}
function kp(e3) {
  return Dp(e3) ? e3 : Ep(e3, "");
}

// ion-dist.asar/assets/v1/shared-73-DfCPGdCT.js
var Ls = `[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\u2060-\\u2069\\u115f\\u1160\\u3164\\uffa0${qz}\\u{e0000}-\\u{e007f}]`;
var Rs = rp(() => RegExp(`(?![\\u200c\\u200d])${Ls}`, "gu"));
function Vs(e3) {
  return kp(e3).replace(Rs(), "");
}

// ion-dist.asar/assets/v1/shared-107-D8fgcL1q.js
function bf(e3) {
  let t3 = e3.replace(/[\\/]$/, ""), n3 = Math.max(t3.lastIndexOf("/"), t3.lastIndexOf("\\"));
  return n3 === -1 ? t3 : t3.slice(n3 + 1);
}

// ion-dist.asar/assets/v1/shared-174-Uzjlgfhw.js
function wS(e3) {
  return e3.replace(/\\/g, "/");
}
var OS = /(?:^|\/)\.\.?(?:\/|$)/;
function kS(e3) {
  return OS.test(e3);
}
function HS(e3) {
  let t3 = e3.length;
  for (; t3 > 0 && (e3[t3 - 1] === "." || e3[t3 - 1] === " "); ) t3--;
  return t3 === e3.length ? e3 : e3.slice(0, t3);
}

// ion-dist.asar/assets/v1/shared-31-BVA5hc9B.js
var zv = [/\/mnt\/\.auto-memory(\/|$)/, /^\/mnt\/memory(\/|$)/, /^\/tmp\/claude\/memory(\/|$)/, /\/\.claude\/agent-memory(?:-local)?(\/|$)/, /\/local-agent-mode-sessions\/[^/]+\/[^/]+\/(memory|spaces\/[^/]+\/memory|agent\/memory)(\/|$)/];
function Bv(e3) {
  for (let t3 of zv) if (t3.test(e3)) return true;
  return false;
}
var Hv = /\/\.claude\/projects\/[^/]+\/(memory|tiny_memory)(\/|$)/;
function Gv(e3) {
  return Bv(e3) || Hv.test(e3);
}

// ion-dist.asar/assets/v1/shared-39-DbjNCFD5.js
function RS(e3) {
  let t3 = BS(e3);
  if (t3 === void 0 || t3.length <= 500) return t3;
  let n3 = (t3.charCodeAt(499) & 64512) == 55296 ? 499 : 500;
  return `${t3.slice(0, n3)}\u2026`;
}
function BS(e3) {
  if (typeof e3 != "string") return;
  let t3 = Vs(GR(e3.replace(/[\u2028\u2029]/g, `
`)).replace(/\s+/g, " ")).trim();
  return t3 === "" ? void 0 : t3;
}

// ion-dist.asar/assets/v1/c9d9c59ad-ChYn0-j4.js
function e2(e3) {
  let t3 = new Uint8Array(128);
  for (let n3 of e3) t3[n3.charCodeAt(0)] = 1;
  return t3;
}
var t2 = e2(` 	\r
\\'"\`$#;&|()<>`);
var n2 = e2(` 	\r
'"\`$#;&|()<>`);
var r = e2('"\\$`');
var i = e2('"$`');
function a3(e3, t3) {
  return t3 < 128 && e3[t3] === 1;
}
function o3(e3, t3) {
  return { kind: e3, nested: t3, inQuotes: false, words: [], word: "", open: false, literal: false, role: "word" };
}
function s3(e3) {
  let t3 = e3.top;
  if (!t3.open) return;
  let { word: n3, role: r2 } = t3;
  t3.word = "", t3.open = false, t3.literal = false, t3.role = "word", r2 === "word" ? t3.words.push(n3) : r2 !== "target" && e3.bodies.push({ delimiter: n3, tabs: r2 === "delimiterTabs" });
}
function c3(e3, t3) {
  let n3 = e3.top;
  if (n3.words.length === 0 && t3 === "seq" && e3.flow[e3.flow.length - 1]?.term !== "close") return;
  let { words: r2 } = n3;
  n3.words = [], n3.role = "word", n3.nested ? e3.nested.push(r2) : e3.flow.push({ words: r2, term: t3 });
}
function l2(e3, t3) {
  let n3 = o3(t3, t3 !== "paren" || e3.top.nested);
  e3.stack.push(n3), e3.top = n3;
}
function u2(e3) {
  let { kind: t3 } = e3.top;
  e3.stack.pop(), e3.top = e3.stack[e3.stack.length - 1], t3 !== "paren" && (e3.top.word += "\0", e3.top.open = true, e3.top.literal = true);
}
function d3(e3) {
  for (let t3 = 0; t3 < e3.length; t3++) {
    let n3 = e3.charCodeAt(t3);
    if (n3 < 48 || n3 > 57) return false;
  }
  return e3 !== "";
}
function f3(e3, t3, n3, r2, i2) {
  let a4 = i2;
  for (let i3 = t3; i3 < e3.length; i3++) {
    let t4 = e3[i3];
    if (t4 === n3) a4 += 1;
    else if (t4 === r2 && (--a4, a4 === 0)) return i3 + 1;
  }
  return e3.length;
}
function p3(e3) {
  let { text: t3, bodies: n3 } = e3;
  for (let { delimiter: r2, tabs: i2 } of n3) for (; e3.at < t3.length; ) {
    let n4 = e3.at;
    for (; i2 && t3.charAt(n4) === "	"; ) n4 += 1;
    let a4 = t3.indexOf(`
`, e3.at), o4 = a4 === -1 ? t3.length : a4;
    e3.at = a4 === -1 ? t3.length : a4 + 1;
    let s4 = o4 > n4 && t3.charCodeAt(o4 - 1) === 13 ? o4 - 1 : o4;
    if (t3.slice(n4, s4) === r2) break;
  }
  n3.length = 0;
}
function m3(e3, t3) {
  let { text: n3 } = e3, r2 = e3.top, i2 = n3.charAt(e3.at + 1);
  if (i2 === "(") n3.charAt(e3.at + 2) === "(" ? (e3.at = f3(n3, e3.at + 3, "(", ")", 2), r2.word += "\0", r2.open = true, r2.literal = true) : (l2(e3, "subst"), e3.at += 2);
  else if (i2 === "$") r2.word += "$$", r2.open = true, e3.at += 2;
  else if (i2 === "{") {
    let t4 = f3(n3, e3.at + 2, "{", "}", 1);
    r2.word += n3.slice(e3.at, t4), r2.open = true, e3.at = t4;
  } else if (!t3 && i2 === "'") {
    let t4 = e3.at + 2;
    for (; t4 < n3.length && n3[t4] !== "'"; ) t4 += n3[t4] === "\\" ? 2 : 1;
    r2.word += n3.slice(e3.at + 2, Math.min(t4, n3.length)), r2.open = true, r2.literal = true, e3.at = t4 + 1;
  } else !t3 && i2 === '"' ? (r2.inQuotes = true, r2.open = true, r2.literal = true, e3.at += 2) : (r2.word += "$", r2.open = true, e3.at += 1);
}
function h2(e3) {
  let { text: t3 } = e3, n3 = e3.top, r2 = t3.charAt(e3.at), i2 = t3.charAt(e3.at + 1);
  if (i2 === "(") {
    l2(e3, "subst"), e3.at += 2;
    return;
  }
  if (n3.open && !n3.literal && n3.word.length <= 4 && d3(n3.word) ? (n3.word = "", n3.open = false) : s3(e3), r2 === "<" && i2 === "<") {
    let r3 = t3.charAt(e3.at + 2);
    n3.role = r3 === "<" ? "target" : r3 === "-" ? "delimiterTabs" : "delimiter", e3.at += r3 === "<" || r3 === "-" ? 3 : 2;
    return;
  }
  n3.role = "target";
  let a4 = r2 + i2;
  e3.at += a4 === ">>" || a4 === ">&" || a4 === ">|" || a4 === "<&" || a4 === "<>" ? 2 : 1;
}
function g2(e3) {
  let { text: t3 } = e3, n3 = e3.top;
  if (!e3.powershell || !n3.open || n3.literal || n3.word !== "@") return false;
  let r2 = e3.at + 1;
  for (; r2 < t3.length && " 	\r".includes(t3.charAt(r2)); ) r2 += 1;
  return r2 === t3.length || t3.charAt(r2) === `
`;
}
function _(e3) {
  let { text: t3 } = e3, n3 = `${t3.charAt(e3.at)}@`;
  e3.top.literal = true;
  let r2 = t3.indexOf(`
`, e3.at);
  for (; r2 !== -1; ) {
    if (t3.startsWith(n3, r2 + 1)) {
      e3.at = r2 + 1 + n3.length;
      return;
    }
    r2 = t3.indexOf(`
`, r2 + 1);
  }
  e3.at = t3.length;
}
function v(e3) {
  let { text: t3 } = e3, n3 = e3.top, r2 = t3.charAt(e3.at + 1);
  if (r2 === `
`) {
    e3.at += 2;
    return;
  }
  n3.word += r2 === "" ? t3.charAt(e3.at) : r2, n3.open = true, n3.literal = true, e3.at += r2 === "" ? 1 : 2;
}
function y(e3) {
  let { text: t3 } = e3, n3 = e3.at + 1;
  for (; n3 < t3.length && !a3(e3.unquotedStops, t3.charCodeAt(n3)); ) n3 += 1;
  e3.top.word += t3.slice(e3.at, n3), e3.top.open = true, e3.at = n3;
}
function b(e3) {
  let { text: t3 } = e3, n3 = e3.top, r2 = t3.charAt(e3.at);
  if (r2 === '"') n3.inQuotes = false, e3.at += 1;
  else if (r2 === "\\" && !e3.powershell) {
    let r3 = t3.charAt(e3.at + 1);
    r3 === `
` ? e3.at += 2 : r3 === '"' || r3 === "\\" || r3 === "$" || r3 === "`" ? (n3.word += r3, e3.at += 2) : (n3.word += "\\", e3.at += 1);
  } else if (r2 === "$") m3(e3, true);
  else if (r2 === "`") e3.powershell ? v(e3) : (l2(e3, "tick"), e3.at += 1);
  else {
    let r3 = e3.at + 1;
    for (; r3 < t3.length && !a3(e3.quotedStops, t3.charCodeAt(r3)); ) r3 += 1;
    n3.word += t3.slice(e3.at, r3), e3.at = r3;
  }
}
function x(e3) {
  let { text: t3 } = e3, n3 = e3.top;
  switch (t3.charAt(e3.at)) {
    case " ":
    case "	":
    case "\r":
      s3(e3), e3.at += 1;
      return;
    case `
`:
      s3(e3), c3(e3, "seq"), e3.at += 1, p3(e3);
      return;
    case "\\":
      e3.powershell ? y(e3) : v(e3);
      return;
    case "'": {
      if (g2(e3)) {
        _(e3);
        return;
      }
      let r2 = t3.indexOf("'", e3.at + 1), i2 = r2 === -1 ? t3.length : r2;
      n3.word += t3.slice(e3.at + 1, i2), n3.open = true, n3.literal = true, e3.at = i2 + 1;
      return;
    }
    case '"':
      if (g2(e3)) {
        _(e3);
        return;
      }
      n3.inQuotes = true, n3.open = true, n3.literal = true, e3.at += 1;
      return;
    case "`":
      if (e3.powershell) {
        v(e3);
        return;
      }
      n3.kind === "tick" ? (s3(e3), c3(e3, "close"), u2(e3)) : l2(e3, "tick"), e3.at += 1;
      return;
    case "$":
      m3(e3, false);
      return;
    case "#":
      if (n3.open) n3.word += "#", e3.at += 1;
      else {
        let n4 = t3.indexOf(`
`, e3.at);
        e3.at = n4 === -1 ? t3.length : n4;
      }
      return;
    case ";":
      s3(e3), c3(e3, "seq"), e3.at += 1;
      return;
    case "&": {
      s3(e3);
      let r2 = t3.charAt(e3.at + 1);
      r2 === "&" ? (c3(e3, "and"), e3.at += 2) : r2 === ">" ? (n3.role = "target", e3.at += t3.charAt(e3.at + 2) === ">" ? 3 : 2) : (c3(e3, "bg"), e3.at += 1);
      return;
    }
    case "|": {
      s3(e3);
      let n4 = t3.charAt(e3.at + 1);
      c3(e3, n4 === "|" ? "or" : "pipe"), e3.at += n4 === "|" || n4 === "&" ? 2 : 1;
      return;
    }
    case "(":
      s3(e3), l2(e3, "paren"), e3.at += 1;
      return;
    case ")":
      s3(e3), n3.kind === "paren" || n3.kind === "subst" ? (c3(e3, "close"), u2(e3)) : c3(e3, "seq"), e3.at += 1;
      return;
    case "<":
      if (e3.powershell && t3.charAt(e3.at + 1) === "#") {
        s3(e3);
        let n4 = t3.indexOf("#>", e3.at + 2);
        e3.at = n4 === -1 ? t3.length : n4 + 2;
        return;
      }
      h2(e3);
      return;
    case ">":
      h2(e3);
      return;
    default:
      y(e3);
  }
}
function S(e3, a4 = "posix") {
  let l3 = o3("root", false), d4 = a4 === "powershell", f5 = { text: e3, at: 0, stack: [l3], top: l3, flow: [], nested: [], bodies: [], powershell: d4, unquotedStops: d4 ? n2 : t2, quotedStops: d4 ? i : r };
  for (; f5.at < e3.length; ) f5.top.inQuotes ? b(f5) : x(f5);
  for (; f5.stack.length > 1; ) s3(f5), c3(f5, "close"), u2(f5);
  return s3(f5), c3(f5, "end"), [...f5.flow.map(({ words: e4 }) => ({ words: e4 })), ...f5.nested.map((e4) => ({ words: e4 }))];
}

// ion-dist.asar/assets/v1/c88858fdd-DNcoBxMs.js
var ve = /(?:[A-Za-z]:[/\\]|\/)[^\s'"]+/g;
function S2(e3, t3) {
  let n3 = e3.match(ve);
  if (!n3) return false;
  for (let e4 of n3) if (t3(e4.replace(/[,;|&>]+$/, ""))) return true;
  return false;
}
var O = 8192;
var k = /^(?:cd +(?:'[^']*'|"[^"$`\\]*"|[\w./~:+,%-]+) *(?:&&|;) *)+(?=\S)/;
var Ne = /* @__PURE__ */ new Set(["cd", "pushd", "sl", "set-location", "push-location"]);
var A = /[^\s/:~]~\d+(?:\.[^\s/:]*)?\/+[^\s/]/;
var j = new Set(["bun bunx node npm npx pnpm pnpx yarn deno tsc tsx vitest jest eslint oxlint prettier oxfmt turbo vite next", "playwright python python3 pip pip3 uv uvx poetry pytest ruff mypy black go cargo rustc rustup make cmake", "bazel gradle mvn swift xcodebuild dotnet git gh docker docker-compose kubectl helm ls cat head tail wc find", "fd rg grep sed awk jq tree du stat file diff sort uniq cut tr date sleep which mkdir rm mv cp touch chmod", "ln pwd cd get-childitem get-content select-string set-location push-location test-path new-item", "remove-item copy-item move-item dir"].join(" ").split(" "));
var Pe = /^(?:awk|eslint|fd|ln|ls|mv|mvn|npm|npx|oxfmt|oxlint|rg|rm|xcodebuild)$/;
var Fe = /* @__PURE__ */ new Set(["time", "nice"]);
var Ie = /^(?!-)[A-Za-z0-9._/~:+,@%-]+$/;
var Le = new Set(["count", "extended-regexp", "files-with-matches", "fixed-strings", "hidden", "ignore-case", "invert-match", "line-number", "no-filename", "no-heading", "no-ignore", "only-matching", "recursive", "smart-case", "with-filename", "word-regexp"].map((e3) => `--${e3}`));
function M(e3, t3) {
  return { plain: RegExp(`^(?:-(?=.)[${e3}]*(?:[${t3}]\\d+)?|--color=\\w+)$`), numbered: RegExp(`^(?:-[${e3}]*[${t3}]|--(?:after-context|before-context|max-count))$`), script: RegExp(`^(?:-[${e3}]*e|--regexp)$`), long: Le };
}
var N = { plain: /^(?:-(?:[qvfF]+|\d+|[nc][+-]?\d+)|--(?:lines|bytes)=[+-]?\d+)$/, numbered: /^(?:-[nc]|--(?:lines|bytes))$/ };
var P = /* @__PURE__ */ new Map([["cat", { plain: /^-[AbeEnstTuv]+$/ }], ["head", N], ["tail", N], ["grep", M("EFGHILPRTUVZabchilnoqrsuvwxyz", "ABCm")], ["rg", M("0FHILNSUabcilnopqsuvwxz", "ABCMjm")], ["sed", { plain: /^-[nEruzs]+$/, script: /^(?:-[nEruzs]*e|--expression)$/, readScript: /^(?:\d+(?:,(?:\d+|\$))?p|s\/[^/\\]*\/[^/\\]*\/[gp]*)$/ }]]);
var Re = /\\["']|["']\\|(?:^|[\s;|&])\$["']/;
var ze = /^[A-Za-z0-9._/:=+,-]+$/;
var Be = /^'[ -&(-~]*'$/;
var Ve = /^"[ #%&(-[\]-_a-~]*"$/;
var F = /^2>(?:\/dev\/null|&1)$/;
var He = /^(?=.{1,64}$)[\w.-]+\.[A-Za-z][A-Za-z0-9]{0,9}$/;
var Ue = /tokeni[sz][ea]|key(?:board|word|frame|binding|map|stroke|press)|key(?:down|up)(?![a-z])|hotkey|monkey|compass|bypass/gi;
var I = "(?:[\\w-]+(?:\\.[\\w-]+)*\\.[a-z]{2,}|\\d{1,3}(?:\\.\\d{1,3}){3}|localhost)\\.?";
var We = new RegExp([`^${I}(?::[^/]*)?/`, `^${I}:\\d+$`, "^[\\w-]+(?:\\.[\\w-]+)+\\.:", "^[\\w-]+(?:\\.[\\w-]+)*\\.?:\\d+\\/", "^//"].join("|"), "i");
var L = /%[0-9A-F]{2}/i;
var Ke = /^(?:tokens?|passwords?|passwd|secrets?|apikeys?|credentials?)$/i;
var qe = /^(?:pem|ppk|p12|pfx|jks)$/i;
var Je = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:env|netrc|pgpass|npmrc|pypirc|htpasswd))(?:[._-].*)?$/i;
var R = rp(() => {
  let e3 = [/:\/\/[^\s/?#@]+@/, /(?<![\w-])(?:-[a-z]*u|--(?:proxy-)?user)(?:=| *)["']?(?!\d+:\d+(?:[\s"']|$))(?=[\w.])[^\s"':]{1,256}:(?!\/\/)/i, /\bsshpass\b|\bbearer(?: +|\s*[:=]\s*)\S/i, /\b(?:mysql|mariadb)\w*\b.{0,512}\s-p\S/, /(?<![\w-])(?:npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|sntry[su]_[A-Za-z0-9+/=]{20}|glpat-[\w-]{20}|pypi-AgE[\w-]{50})/, /(?<![\w-])-{1,2}[\w-]{0,64}(?:passw(?:or)?d|token|secret|credential)/i, /\bsudo +(?:-[A-Za-z]{1,16} +){0,16}-[A-Za-z]{0,16}S/, /(?<![\w-])-pass(?:in|out)(?![\w-])|(?<![\w$-])(?:pass|env):/i, /\bConvertTo-SecureString\b|\bidentified +by\b/i];
  return { values: e3, anywhere: [...e3, /\b(?:authorization|bearer)\b/i, /(?:^|[ :])(?:login|auth)(?=[ :]|$)/im], namedValue: /(?<![\w$-])(\$?[\w-]+)(["']? *[:=] *| +)(?=\S)/g, credentialName: /token|secret|passw(?:or)?d|passphrase|pass$|pwd|key|auth(?!ors?(?:\b|_))|credential|cookie|session/i };
});
function Ye(e3) {
  if (!e3.includes("@")) return true;
  if (e3.includes(":")) return false;
  let t3 = e3.replace(/(?:^|\/)@[\w-]+\//g, "/");
  return !t3.includes("@") || /^[^@]+@(?:\d[\w.+~-]*|[A-Za-z][\w-]*)$/.test(t3);
}
function z(e3) {
  return (e3.match(/[A-Za-z0-9]{20,}/g) ?? []).some((e4) => /[A-Za-z]/.test(e4) && /\d/.test(e4));
}
function Xe(e3) {
  return e3.slice(e3.lastIndexOf("/") + 1);
}
function Ze(e3) {
  let t3 = Xe(e3.replace(/(?<!\/\.*)(?:\/\.*)+$/, "")).split(/[-._]/);
  return t3.some((e4, n3) => Ke.test(e4) || /^api$/i.test(e4) && /^keys?$/i.test(t3[n3 + 1] ?? ""));
}
function Qe(e3) {
  let { credentialName: t3 } = R(), n3 = e3.replace(/[-._]/g, "");
  return Je.test(e3) || z(n3) || e3.replace(Ue, "").split(/[-._]/).some((e4) => t3.test(e4) || e4.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).some((e5) => qe.test(e5)));
}
function $e(e3) {
  let t3 = e3.length;
  for (; t3 > 0 && (e3[t3 - 1] === " " || e3[t3 - 1] === "\r"); ) t3--;
  return e3.slice(0, t3);
}
function et(e3) {
  let t3 = e3.replace(/[^\S\r\n]+/g, " "), n3 = t3.normalize("NFKC"), r2 = (e4) => e4.replace(/["'`\\\p{Default_Ignorable_Code_Point}]/gu, "");
  return /* @__PURE__ */ new Set([t3, r2(t3), n3, r2(n3)]);
}
function tt(e3) {
  let { anywhere: t3, namedValue: n3, credentialName: r2 } = R(), i2 = et(e3), [, a4] = i2;
  if (a4 !== void 0 && MR(a4).length > 0) return true;
  for (let e4 of i2) {
    if (t3.some((t4) => t4.test(e4))) return true;
    for (let [, t4, i3] of e4.matchAll(n3)) {
      let e5 = t4.startsWith("$") ? i3.includes("=") : i3.trim() !== "" || /^-|_|^passw(?:or)?d$/i.test(t4) || /[a-z][A-Z]/.test(t4);
      if (r2.test(t4) && e5) return true;
    }
  }
  return false;
}
function V(e3) {
  let t3 = wS(e3).toLowerCase().split("/").map((e4) => e4 === "." || e4 === ".." ? e4 : HS(e4)).join("/");
  if (A.test(t3) || Gv(t3)) return true;
  if (t3.startsWith("/") && !t3.includes("//") && !kS(t3)) return false;
  let n3 = [];
  for (let e4 of t3.split("/")) e4 === ".." ? n3.pop() : e4 !== "." && e4 !== "" && n3.push(e4);
  return Gv(`/${n3.join("/")}`);
}
function nt(e3) {
  let t3 = e3.replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase();
  for (let e4 of /* @__PURE__ */ new Set([t3.replace(/\\/g, "/"), t3.replace(/["'`\\]/g, "")])) {
    if (/\.claude[. ]*(?:\/\.?)*\/(?:projects[. ]*\/[^/\s]|agent-memory)/.test(e4) || A.test(e4) || S2(e4, V)) return true;
    let t4 = e4.split(/[\s;&|()<>]/).filter((e5) => e5 !== ""), n3;
    for (let e5 = 0; e5 < t4.length; e5++) if (Ne.has(t4[e5].toLowerCase())) {
      for (; e5 + 1 < t4.length && /^-./.test(t4[e5 + 1]); ) e5++;
      let r2 = t4[e5 + 1];
      if (r2 === void 0) break;
      if (e5++, n3 = n3 === void 0 || /^(?:[/~$]|[A-Za-z]:\/)/.test(r2) ? r2 : `${n3}/${r2}`, n3.length > 512 || V(n3)) return true;
    } else if (n3 !== void 0 && V(`${n3}/${t4[e5]}`)) return true;
  }
  return false;
}
function H(e3) {
  if (/\$\(|`|[<>]\(/.test(e3)) return;
  let t3 = [[]], n3 = "", r2, i2 = () => {
    n3 !== "" && (t3[t3.length - 1].push(n3), n3 = "");
  };
  for (let a4 = 0; a4 < e3.length; a4++) {
    let o4 = e3[a4], s4 = e3[a4 + 1];
    if (r2 !== void 0) n3 += o4, o4 === r2 ? r2 = void 0 : o4 === "\\" && r2 === '"' && s4 !== void 0 && (n3 += s4, a4++);
    else if (o4 === "'" || o4 === '"') r2 = o4, n3 += o4;
    else if (o4 === "\\" && (s4 === "'" || s4 === '"')) n3 += o4 + s4, a4++;
    else if (o4 === " ") i2();
    else if (o4 === "(" && (n3 === "" || n3 === "@")) return;
    else o4 === ";" || o4 === "|" || o4 === "&" && e3[a4 - 1] !== ">" && e3[a4 - 1] !== "<" && s4 !== ">" ? (i2(), t3.push([]), (o4 === "&" && s4 === "&" || o4 === "|" && (s4 === "|" || s4 === "&")) && a4++) : n3 += o4;
  }
  return i2(), t3;
}
function rt(e3) {
  let t3 = H(e3);
  return t3 !== void 0 && t3.every((e4) => {
    let t4 = e4.find((e5) => !/^[A-Za-z_]\w*=/.test(e5) && !Fe.has(e5.toLowerCase()));
    return t4 === void 0 || j.has(bf(t4).toLowerCase().replace(/\.exe$/, ""));
  });
}
var it = /^(?:[ef]?grep|rg|findstr|git grep) /;
var at = /^["']?(?:-[A-Za-z]*[Lv]|--files-without-match|--invert-match|\/[Vv]$)/;
function ot(e3) {
  let t3 = e3.trim().replace(k, ""), n3 = H(t3);
  return it.test(t3) && !/[\r\n]/.test(t3) && n3?.length === 1 && !n3[0].some((e4) => at.test(e4));
}
function st(e3) {
  return H(e3)?.at(-1)?.[0] === "find";
}
function U(e3) {
  return Ie.test(e3) && !e3.includes("://") && !We.test(e3) && !L.test(e3) && Ye(e3) && !z(e3) && !Ze(e3);
}
function ct(e3) {
  return ze.test(e3) ? e3 : Be.test(e3) || Ve.test(e3) ? e3.slice(1, -1) : void 0;
}
function lt(e3, t3) {
  let n3 = e3.slice(1, -1).map(ct), r2 = [];
  for (let e4 = 0; e4 < n3.length; e4++) {
    let i2 = n3[e4];
    if (i2 === void 0 || i2 === "") return false;
    if (!i2.startsWith("-")) r2.push(i2);
    else if (t3.numbered?.test(i2)) {
      if (e4++, !/^[+-]?\d+$/.test(n3[e4] ?? "")) return false;
    } else if (t3.script?.test(i2)) {
      e4++;
      let t4 = n3[e4];
      if (t4 === void 0) return false;
      r2.push(t4);
    } else if (!t3.plain.test(i2) && !t3.long?.has(i2)) return false;
  }
  return t3.script ? r2.length === 1 && (t3.readScript?.test(r2[0]) ?? true) : r2.length === 0;
}
function ut(e3) {
  return !F.test(e3) && /[<>]/.test(e3.replace(/'[^']*'|"[^"]*"/g, ""));
}
function dt(e3) {
  let t3 = H(e3);
  if (t3 === void 0 || Re.test(e3) || t3.flat().some(ut)) return;
  let n3 = t3[0], r2 = F.test(n3.at(-1) ?? ""), i2 = r2 ? n3.slice(0, -1) : n3, a4 = i2.at(-1), o4 = P.get(i2[0]);
  if (a4 === void 0 || i2.length < 2 || o4 === void 0 || !lt(i2, o4) || !U(a4)) return;
  let s4 = Xe(a4);
  if (!(!He.test(s4) || !U(s4) || Qe(s4))) return !r2 && t3.length === 1 ? s4 : `${s4}\u2026`;
}
var ft = /(?:^|[^\\])(?:\\\\)*\\$/;
var pt = /(?:^|[^`])(?:``)*`$/;
function W(e3, t3, r2) {
  if (e3 === void 0) return;
  let i2 = (e3.charCodeAt(8191) & 64512) == 55296 ? 8191 : O, a4 = e3.length > i2, o4 = GR(e3.slice(0, i2)), s4 = o4.search(/[^ \t\r\n]/);
  if (s4 === -1 || nt(o4) || tt(o4)) return;
  let c4 = o4.indexOf(`
`, s4), l3 = $e(o4.slice(s4, c4 === -1 ? void 0 : c4).replace(/\t/g, " ")), u3 = a4 || c4 !== -1 && /[^ \t\r\n]/.test(o4.slice(c4));
  if (u3 && t3.test(l3) && l3.at(-2) === " " && (l3 = $e(l3.slice(0, -1))), l3 === "" || /[^\S ]/.test(l3) || Vs(l3) !== l3 || cz().test(l3) || Sz(l3) !== l3 || !rt(l3)) return;
  let d4 = l3.replace(k, ""), f5 = d4.split(/ +/);
  c4 === -1 && a4 && f5.pop();
  let p6 = [];
  for (let e4 of f5) {
    if (p6.length === 4 || !U(e4)) break;
    p6.push(e4);
  }
  if (p6.length === 0) return;
  let m5 = p6.join(" "), h4 = p6.length < f5.length, g4 = r2 === "bash" && h4 && !u3 && P.has(m5) ? dt(d4) : void 0;
  return RS(g4 === void 0 ? u3 || h4 ? `${m5}\u2026` : m5 : `${m5} \u2026 ${g4}`);
}
function mt(e3, t3) {
  return e3 === "PowerShell" ? W(t3, pt) : W(t3, ft, "bash");
}
var ht = /\$[({]|`|[<>]\(/;
function gt(e3, t3, n3) {
  let r2 = n3?.endsWith("\u2026") ? n3.slice(0, -1) : void 0;
  if (e3 === "PowerShell" || t3 === void 0 || t3.length > O || ht.test(t3) || r2 === void 0 || !j.has(r2)) return;
  let i2 = S(t3.trimStart().replace(k, "")).filter(({ words: e4 }) => e4.length > 0);
  return i2.length === 1 && i2[0].words[0] === r2 ? r2 : void 0;
}
function _t(e3) {
  return Pe.test(e3) ? "an" : "a";
}

// ion-dist.asar/assets/v1/cc2d69a8f-D1z7MU3t.js
var f4 = /\x1b(?:\[[0-9:;<=>?]*[ -/]*[@-JL-ln-~]|\[(?:[0-9]{1,3}(?![0-9])|[:;<=>?]){0,32}[ -/]*[mK]|[\]^_](?:[0-9]{0,3};){0,8}|[PXk](?=[^\x07\x1b]*(?:\x07|\x1b\\))(?:[0-9]{0,3};){0,8}|[\\=>]|[ -/]+[0-9A-Z])|\x07/g;
function p4(e3, t3) {
  return e3.replace(f4, t3).replace(t, (e4, n3) => t3 + n3 + t3).replace(n, (e4, n3) => t3 + n3 + t3);
}
function y2(e3) {
  let n3 = a2(e3), r2 = GR(n3);
  return r2 === n3 ? GR(p4(e3, "\u2060")).replaceAll("\u2060", "") : r2;
}

// ion-dist.asar/assets/v1/c52b02f3f-C96S69cl.js
function Gt(e3) {
  return h(e3) ? g(e3.backgroundTaskId) : void 0;
}
function Kt(e3, t3) {
  let n3 = f2(t3, Gt(e3));
  if (!n3) return t3;
  let { match: r2, prose: i2, vouched: a4 } = n3;
  return a4 ? i2.slice(0, r2.index).trimEnd() : i2.slice(r2.index + r2[0].length).trimStart();
}
function O2(e3) {
  return e3.toolUseResultShared !== true && WC(e3.toolUseResult) ? e3.toolUseResult : void 0;
}
var un = /* @__PURE__ */ new Set(["mcp__slackbot__update_status", "mcp__webagent__update_status", "mcp__hearthbot__update_status", "mcp__hearthbot__update_progress_checklist"]);
function dn(e3) {
  return un.has(e3);
}
var Cn = String.raw`(?:${"<artifact-content-authored-by-others/>"}\n)?(?:<remote-control-device-report/>\n)?`;
function Ds(e3) {
  return e3.formatMessage({ defaultMessage: "No matches", id: "mVjbbfvwQl" });
}
var Ms = /^Exit code ([1-9]\d*)(?:\n|$)/;
var Ns = new RegExp(String.raw`^${Cn}Output too large \(([^)\n]+)\)\. Full output saved to: ([^\n]+)\n\nPreview \((?:first ([^)\n]+)|[^)\n]+)\):\n`);
var Ps = /^\(\w+ completed with no output\)$/;
var Fs = /(?:^|\r?\n)<error>[^\n]*<\/error>$/;
function Is(e3, t3) {
  if (!t3) return { text: "" };
  let n3 = O2(e3), r2 = t3, i2 = "";
  for (let e4 of Pt) {
    let t4 = n3?.[e4];
    if (typeof t4 != "string" || t4 === "") continue;
    let a5 = ym(r2, [t4]);
    a5 !== void 0 && (r2 = a5.trimEnd(), e4 === "memoryLimitNote" && (i2 = t4));
  }
  let a4 = Ls2(e3, r2);
  return i2 ? { ...a4, text: [a4.text, i2].filter(Boolean).join(`
`) } : a4;
}
function Ls2(e3, n3) {
  let r2 = e3.toolUseResult;
  if ((WC(r2) || e3.input.run_in_background === true) && m2(r2, n3)) return { text: Kt(r2, n3), state: "background" };
  if ((n3 === "" || Ps.test(n3)) && WC(r2) && r2.stdout === "" && r2.stderr === "" && r2.isImage !== true) return { text: "", state: "no-output" };
  let i2 = e3.isError && !WC(r2) ? Ms.exec(n3) : null, a4 = O2(e3)?.interrupted === true, o4 = a4 ? "interrupted" : void 0, s4 = a4 ? n3.replace(Fs, "") : n3.slice(i2?.[0].length), c4 = i2 ? Number(i2[1]) : void 0, l3 = WC(r2) ? r2.persistedOutputPath : void 0, u3 = typeof l3 == "string", d4 = u3 ? Me(s4) : s4, f5 = u3 ? Ns.exec(d4) : null, p6 = WC(r2) && r2.stdoutHoldsOutputEnd === true;
  return f5 !== null && f5[2] === l3 && (f5[3] || p6) ? { text: d4.slice(f5[0].length).trimEnd(), exitCode: c4, saved: { total: f5[1], path: f5[2], shown: f5[3] }, state: o4 } : { text: d4, exitCode: c4, state: o4 };
}
function Rs2(e3) {
  return typeof O2(e3)?.returnCodeInterpretation == "string" && !st(String(e3.input.command));
}
function zs(e3) {
  return Rs2(e3) && ot(String(e3.input.command)) && Is(e3, e3.output).state === "no-output";
}
var mc = ["committed", "amended", "cherry-picked"];
var hc = ["merged", "rebased"];
var gc = ["created", "edited", "merged", "commented", "closed", "ready", "draft", "auto-merge-enabled", "auto-merge-disabled"];
function _c(e3) {
  return typeof e3 == "object" && !!e3;
}
function vc(e3) {
  return mc.includes(e3);
}
function yc(e3) {
  return hc.includes(e3);
}
function bc(e3) {
  return gc.includes(e3);
}
function xc(e3) {
  if (!_c(e3) || !_c(e3.gitOperation)) return null;
  let t3 = e3.gitOperation, n3 = _c(t3.pr) ? t3.pr : void 0;
  if (n3 && typeof n3.number == "number") return bc(n3.action) ? { kind: "pr", action: n3.action, meta: `#${n3.number}`, url: typeof n3.url == "string" ? n3.url : void 0 } : null;
  let r2 = _c(t3.commit) ? t3.commit : void 0;
  if (r2 && typeof r2.sha == "string") return vc(r2.kind) ? { kind: "commit", commitKind: r2.kind, meta: r2.sha.slice(0, 7) } : null;
  let i2 = _c(t3.push) ? t3.push : void 0;
  if (i2 && typeof i2.branch == "string") return { kind: "push", meta: i2.branch };
  let a4 = _c(t3.branch) ? t3.branch : void 0;
  return a4 && typeof a4.ref == "string" && yc(a4.action) ? { kind: "branch", action: a4.action, meta: a4.ref } : null;
}
var Ec = /[^aeiou][aeiou][bcdfghjklmnpqrstvz]$/i;
var Dc = { begin: "began", bind: "bound", bring: "brought", build: "built", buy: "bought", catch: "caught", choose: "chose", come: "came", cut: "cut", debug: "debugged", dig: "dug", do: "did", draw: "drew", feed: "fed", feel: "felt", fight: "fought", find: "found", fly: "flew", forget: "forgot", freeze: "froze", get: "got", give: "gave", go: "went", have: "had", hide: "hid", hit: "hit", hold: "held", input: "input", keep: "kept", know: "knew", lead: "led", leave: "left", let: "let", lose: "lost", make: "made", mean: "meant", meet: "met", override: "overrode", overwrite: "overwrote", pay: "paid", put: "put", quit: "quit", read: "read", rebuild: "rebuilt", redo: "redid", rerun: "reran", reset: "reset", rewrite: "rewrote", run: "ran", see: "saw", seek: "sought", send: "sent", set: "set", show: "showed", shut: "shut", sit: "sat", sleep: "slept", spend: "spent", spin: "spun", split: "split", spread: "spread", stand: "stood", sweep: "swept", sync: "synced", take: "took", teach: "taught", tear: "tore", tell: "told", think: "thought", throw: "threw", understand: "understood", undo: "undid", unset: "unset", win: "won", unwrap: "unwrapped", unzip: "unzipped", write: "wrote" };
var Oc = { begin: "beginning", commit: "committing", control: "controlling", debug: "debugging", emit: "emitting", equip: "equipping", forget: "forgetting", format: "formatting", input: "inputting", occur: "occurring", omit: "omitting", output: "outputting", permit: "permitting", prefer: "preferring", quit: "quitting", refer: "referring", rerun: "rerunning", reset: "resetting", screenshot: "screenshotting", snapshot: "snapshotting", submit: "submitting", sync: "syncing", transfer: "transferring", unset: "unsetting", unwrap: "unwrapping", unzip: "unzipping" };
function kc(e3) {
  return (e3.match(/[aeiou]/gi) ?? []).length;
}
function Ac(e3) {
  let t3 = e3.toLowerCase();
  return Object.hasOwn(Oc, t3) ? Oc[t3] : /[^eoy]e$/i.test(e3) ? e3.slice(0, -1) + "ing" : Ec.test(e3) && kc(e3) === 1 ? e3 + e3.slice(-1) + "ing" : e3 + "ing";
}
function jc(e3) {
  let t3 = e3.toLowerCase();
  return Object.hasOwn(Dc, t3) ? Dc[t3] : /e$/i.test(e3) ? e3 + "d" : /[^aeiou]y$/i.test(e3) ? e3.slice(0, -1) + "ied" : Ec.test(e3) && kc(e3) === 1 ? e3 + e3.slice(-1) + "ed" : Object.hasOwn(Oc, t3) ? Oc[t3].slice(0, -3) + "ed" : e3 + "ed";
}
function Mc(e3, t3) {
  return /^[A-Z]/.test(e3) ? t3.charAt(0).toUpperCase() + t3.slice(1) : t3;
}
function Nc(e3) {
  return /^[A-Za-z]+$/.test(e3) ? e3 !== e3.toUpperCase() : false;
}
var Pc = new Set("add.analyze.append.apply.archive.assert.attempt.audit.autofix.await.benchmark.bisect.call.capture.check.click.clone.collect.compare.compile.compute.confirm.connect.convert.copy.count.create.curl.decode.delete.deploy.detect.disable.discard.dismiss.display.download.dump.edit.emit.enable.encode.ensure.enumerate.evaluate.execute.expand.expect.export.extract.fetch.fill.filter.fix.flush.focus.follow.generate.grep.identify.ignore.import.include.inject.insert.inspect.install.invoke.kill.launch.lint.list.load.locate.loop.measure.merge.monitor.move.navigate.normalize.parse.patch.pick.ping.pipe.poll.post.prepare.preview.print.probe.profile.prune.publish.pull.push.queue.rebase.recheck.record.recover.redirect.reduce.refresh.regenerate.reinstall.relaunch.reload.remove.rename.render.reopen.repeat.replay.reply.report.request.resolve.restart.restore.retry.revert.save.scan.screenshot.scroll.search.select.serialize.serve.settle.skip.snapshot.sort.spawn.squash.stage.start.stash.stop.strip.summarize.switch.sync.tail.tally.test.toggle.touch.trace.track.trigger.trim.truncate.try.typecheck.unblock.uninstall.unlink.unmount.unpack.update.upgrade.upload.validate.verify.visit.wait.walk.warn.wipe".split("."));
var Fc = /* @__PURE__ */ new Set([...Object.keys(Dc), ...Object.keys(Oc), ...Pc]);
var Ic = new Set("output.input.lead.feed.spread.set.cut.split.hit.let.put.quit.shut.read.go.make.dig.tear.win.fly.spin.control.permit.have.hold.keep.mean.feel.do.see.know.think.understand".split("."));
var Lc = new Set([...Fc].filter((e3) => !Ic.has(e3)));
var Rc = /(?<![\w-])((?:(?:[Aa]nd|[Tt]hen)\s+)+)([a-z]{2,16})(?=$|[\s,;!?]|\.(?:\s|$))/g;
var zc = /^(?:\s+\w+){0,2}\s+(?:is|are|was|were|has|have|do|does|did|will|would|should|can|could|passes|passed|fails|failed|exists|works|worked|succeeds|succeeded|stays|remains|looks|runs|ran|not|if|when|unless|whether)(?:n['\u2019]t)?\b/;
function Bc(e3, t3) {
  return e3.replace(Rc, (n3, r2, i2, a4) => Lc.has(i2) && !zc.test(e3.slice(a4 + n3.length)) ? r2 + t3(i2) : n3);
}
var Vc = /^(re|un|de|pre|co|sub|over|out|mis|auto|post)-(.+)$/i;
function Hc(e3) {
  let t3 = e3.trimStart(), n3 = e3.slice(0, e3.length - t3.length), r2 = /^(\S+)([\s\S]*)$/.exec(t3);
  if (!r2) return;
  let [, i2, a4] = r2, o4 = Vc.exec(i2);
  if (o4 && Nc(o4[2])) {
    let [, e4, t4] = o4, r3 = (e4 + t4).toLowerCase(), s4 = t4.toLowerCase();
    if (!Fc.has(r3) && !Fc.has(s4)) return;
    let c4 = (n4, i3) => e4 + "-" + Mc(t4, Object.hasOwn(n4, r3) ? n4[r3].slice(e4.length) : i3(t4));
    return { running: n3 + c4(Oc, Ac) + Bc(a4, Ac), done: n3 + c4(Dc, jc) + Bc(a4, jc), infinitive: n3 + i2.toLowerCase() + a4 };
  }
  if (!(!Nc(i2) || !Fc.has(i2.toLowerCase()))) return { running: n3 + Mc(i2, Ac(i2)) + Bc(a4, Ac), done: n3 + Mc(i2, jc(i2)) + Bc(a4, jc), infinitive: n3 + i2.charAt(0).toLowerCase() + i2.slice(1) + a4 };
}
var hl = /^(?:find|locate|identify|detect|verify|confirm|ensure|validate|check that|make sure)\b(?!.*\b(?:no|not|none|nothing)\b)/;
function Cl(e3) {
  switch (e3) {
    case "Bash":
    case "BashTool":
    case "PowerShell":
      return "bash";
    case "Read":
      return "file";
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return "diff";
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
    case "TaskGet":
    case "TaskList":
    case "TaskStop":
      return "todos";
    case "ExitPlanMode":
      return "plan";
    case "AskUserQuestion":
      return "question";
    case "SendMessage":
      return "peerMessage";
    default:
      return dn(e3) ? "agent_status" : "text";
  }
}
function Dl(e3) {
  let t3 = e3.replaceAll("\x9B", "\x1B[");
  return t3.includes("\x1B") ? y2(GR(t3)) : e3;
}
function Ol(e3) {
  return GR(Dl(e3));
}
var Jl = Zt({ done: { defaultMessage: "Ran", id: "p7kce8axvQ" }, running: { defaultMessage: "Running", id: "lxM7xM3Cwp" }, failed: { defaultMessage: "Failed to run", id: "/8VybC9Ozs" } });
function Yl(e3, t3) {
  return e3.formatMessage({ defaultMessage: "{article, select, an {an \u201C{program}\u201D command} other {a \u201C{program}\u201D command}}", id: "MbOtVEEd1p" }, { article: _t(t3), program: t3 });
}
var $l = Zt({ committed: { defaultMessage: "Committed", id: "OpK0OuYu2T" }, amended: { defaultMessage: "Amended commit", id: "RWorJGG4Uq" }, "cherry-picked": { defaultMessage: "Cherry-picked", id: "6EhsDEGXAK" } });
var eu = Zt({ committed: { defaultMessage: "Committing", id: "/ucTIM8Nq9" }, amended: { defaultMessage: "Amending commit", id: "Y3HxncyW0I" }, "cherry-picked": { defaultMessage: "Cherry-picking", id: "AOnrCOqhes" } });
var tu = Zt({ merged: { defaultMessage: "Merged", id: "gqAbfkDpG6" }, rebased: { defaultMessage: "Rebased onto", id: "sS8FoqSAw8" } });
var nu = Zt({ merged: { defaultMessage: "Merging", id: "jtnMqE0m1F" }, rebased: { defaultMessage: "Rebasing onto", id: "FkJOlqTS3s" } });
var ru = Zt({ created: { defaultMessage: "Created PR", id: "6Wj8Gjltbs" }, edited: { defaultMessage: "Edited PR", id: "TJPpxH4pdP" }, merged: { defaultMessage: "Merged PR", id: "wcYVN4TOmR" }, commented: { defaultMessage: "Commented on PR", id: "SxHrgT5s4I" }, closed: { defaultMessage: "Closed PR", id: "bGHRSBjvw/" }, ready: { defaultMessage: "Marked PR ready", id: "jRR+x7OJTO" }, draft: { defaultMessage: "Marked PR draft", id: "qelbuXry5t" }, "auto-merge-enabled": { defaultMessage: "Enabled auto-merge", id: "LJiIMSrw29" }, "auto-merge-disabled": { defaultMessage: "Disabled auto-merge", id: "WdxzyRXFjp" } });
var iu = Zt({ created: { defaultMessage: "Creating PR", id: "Od/KpJ6PLI" }, edited: { defaultMessage: "Editing PR", id: "pctifE0z+X" }, merged: { defaultMessage: "Merging PR", id: "p80c+8yxXP" }, commented: { defaultMessage: "Commenting on PR", id: "9Pe+qjgFfR" }, closed: { defaultMessage: "Closing PR", id: "GMIk1rcvZo" }, ready: { defaultMessage: "Marking PR ready", id: "pfJyLRoHoj" }, draft: { defaultMessage: "Marking PR draft", id: "WedfC1Evck" }, "auto-merge-enabled": { defaultMessage: "Enabling auto-merge", id: "6VeiFa+jgJ" }, "auto-merge-disabled": { defaultMessage: "Disabling auto-merge", id: "kVe5R90gSD" } });
function vu(e3, t3) {
  if (t3) return e3.formatMessage({ defaultMessage: "Failed to {action}", id: "ZF8FhMw9QY" }, { action: t3.infinitive });
}
function yu(e3, t3) {
  switch (t3.kind) {
    case "commit":
      return { verb: e3.formatMessage($l[t3.commitKind]), runningVerb: e3.formatMessage(eu[t3.commitKind]) };
    case "push":
      return { verb: e3.formatMessage({ defaultMessage: "Pushed", id: "eS8qOR3ACS" }), runningVerb: e3.formatMessage({ defaultMessage: "Pushing", id: "Mq/BIRn3ci" }) };
    case "branch":
      return { verb: e3.formatMessage(tu[t3.action]), runningVerb: e3.formatMessage(nu[t3.action]) };
    case "pr":
      return { verb: e3.formatMessage(ru[t3.action]), runningVerb: e3.formatMessage(iu[t3.action]) };
  }
}
function shellLabel(e3, n3) {
  let i2 = n3.name, a4 = n3.input, p6 = Cl(i2), o4 = (e4) => typeof a4[e4] === "string" ? a4[e4] : void 0, s4 = (e4) => {
    let t3 = o4(e4);
    return t3 === void 0 ? t3 : cc(t3);
  }, c4 = (e4) => s4(e4)?.trim() || void 0;
  switch (i2) {
    case "Bash":
    case "BashTool":
    case "PowerShell": {
      let t3 = c4("description"), r2 = t3 === void 0 ? mt(i2, o4("command")) : void 0, s5 = n3.isError ? null : xc(n3.toolUseResult);
      if (s5) {
        let { verb: n4, runningVerb: i3 } = yu(e3, s5);
        return { verb: n4, runningVerb: i3, meta: s5.meta ?? t3 ?? r2, metaIsCode: s5.meta !== void 0 || r2 !== void 0, metaHref: s5.kind === "pr" ? s5.url : void 0, kind: p6 };
      }
      let l3 = t3 ? Hc(t3) : void 0, u3 = gt(i2, o4("command"), r2);
      return { verb: e3.formatMessage(Jl.done), runningVerb: e3.formatMessage(Jl.running), meta: t3 ?? (u3 === void 0 ? r2 : Yl(e3, u3)) ?? e3.formatMessage({ defaultMessage: "a command", id: "NDm507NaPL" }), metaIsCode: r2 !== void 0 && u3 === void 0, runningLabel: l3?.running ?? t3, doneLabel: l3 === void 0 || hl.test(l3.infinitive) && Rs2(n3) ? t3 : l3.done, neutralLabel: t3, note: zs(n3) ? Ds(e3) : void 0, doneLabelNeedsBackgroundConfirmation: a4.run_in_background === true || o2(i2) && m2(n3.toolUseResult, n3.output), failedLabel: vu(e3, l3), failedVerb: e3.formatMessage(Jl.failed), kind: p6 };
    }
  }
}

// ion-dist.asar/assets/v1/c38a51fa0-oZ2whkjp.js
var p5 = { display: "block", background: "var(--cds-bg-git-added)" };
var m4 = { display: "block", background: "var(--cds-bg-git-removed)" };
var h3 = /@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/y;
var g3 = RegExp(`^${h3.source}`, "m");
var _2 = 2e3;
var v2 = { "[-": { close: "-]", style: { background: m4.background } }, "{+": { close: "+}", style: { background: p5.background } } };
var y3 = /\[-|\{\+/g;
function b2(e3) {
  return e3 ? /--(?:word-diff|color-words)/.test(e3) ? "words" : "lines" : "either";
}
function x2(e3, t3) {
  let n3 = g3.exec(e3);
  if (!n3) return null;
  let r2 = t3 === "lines" ? null : w(e3, n3.index);
  if (t3 === "words") return r2;
  let { segments: i2, addsUp: a4 } = C(e3);
  return r2 && !(i2 && a4) ? r2 : i2;
}
function S3(e3) {
  let t3 = [], n3 = 0, r2, i2 = (i3, a4) => {
    i3 > n3 && t3.push({ text: e3.slice(n3, i3), style: r2 }), n3 = i3, r2 = a4;
  };
  return { segments: t3, cutRun: i2, colored: () => (i2(e3.length, void 0), t3.some((e4) => e4.style) ? t3 : null) };
}
function C(e3) {
  let { segments: t3, cutRun: n3, colored: r2 } = S3(e3), i2, a4 = 0, o4 = 0, s4 = true, c4 = 0;
  for (; c4 < e3.length && t3.length < _2; ) {
    let t4 = e3.indexOf(`
`, c4), r3 = t4 === c4 || e3.startsWith(`\r
`, c4) ? " " : e3[c4], l3;
    if (r3 === "+" && o4 > 0) o4--, l3 = p5;
    else if (r3 === "-" && a4 > 0) a4--, l3 = m4;
    else if (r3 === " " && a4 > 0 && o4 > 0) a4--, o4--;
    else if (r3 !== "\\") {
      s4 &&= a4 + o4 === 0, h3.lastIndex = c4;
      let t5 = h3.exec(e3);
      a4 = t5 ? Number(t5[1] ?? 1) : 0, o4 = t5 ? Number(t5[2] ?? 1) : 0;
    }
    l3 !== i2 && (n3(c4, l3), i2 = l3), c4 = t4 < 0 ? e3.length : t4 + 1;
  }
  return s4 &&= c4 < e3.length || a4 + o4 === 0, n3(c4, void 0), { segments: r2(), addsUp: s4 };
}
function w(e3, t3) {
  let { segments: n3, cutRun: r2, colored: i2 } = S3(e3), a4 = t3;
  for (; a4 < e3.length && n3.length < _2; ) {
    let t4 = e3.indexOf(`
`, a4), i3 = e3.slice(a4, t4 < 0 ? void 0 : t4), o4 = /* @__PURE__ */ new Set();
    y3.lastIndex = 0;
    for (let e4 = y3.exec(i3); e4 && n3.length < _2; e4 = y3.exec(i3)) {
      let { close: t5, style: n4 } = v2[e4[0]], s4 = o4.has(e4[0]) ? -1 : i3.indexOf(t5, y3.lastIndex);
      if (s4 === -1) {
        o4.add(e4[0]);
        continue;
      }
      y3.lastIndex = s4 + t5.length, r2(a4 + e4.index, n4), r2(a4 + y3.lastIndex, void 0);
    }
    a4 += i3.length + 1;
  }
  return i2();
}
export {
  p as ansiRuns,
  m as ansiStyle,
  Ol as cleanLabel,
  b2 as diffKind,
  x2 as diffRuns,
  a as hasAnsi,
  Is as outputView,
  shellLabel as shippedShellLabel
};
