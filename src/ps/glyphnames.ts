/** Which character each letter's name stands for, by the names Adobe publishes for its 14 base fonts. */

/** The letters of Adobe's standard encoding. A number sets the code of the name after it; the names that follow count on from there. */
const CODES = `32 space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash zero one two three
four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash
bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde 161 exclamdown
cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl 177 endash dagger
daggerdbl periodcentered 182 paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand 191 questiondown 193 grave
acute circumflex tilde macron breve dotaccent dieresis 202 ring cedilla 205 hungarumlaut ogonek caron emdash 225 AE 227 ordfeminine 232 Lslash Oslash
OE ordmasculine 241 ae 245 dotlessi 248 lslash oslash oe germandbls`;
/** The other names, as `x` and a character's number, then the names of that character and of those that follow it. */
const NAMES = `x20 space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four
five six seven eight nine colon semicolon less equal greater question at x5b bracketleft backslash bracketright asciicircum underscore grave x7b braceleft bar
braceright asciitilde xa1 exclamdown cent sterling currency yen brokenbar section dieresis copyright xa9 copyrightserif xa9 copyrightsans ordfeminine
guillemotleft logicalnot xae registered xae registerserif xae registersans macron degree plusminus twosuperior threesuperior acute mu paragraph periodcentered
cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown xc6 AE xd0 Eth xd7 multiply Oslash xde Thorn germandbls xe6 ae
xf0 eth xf7 divide oslash xfe thorn x110 Dcroat dcroat x131 dotlessi x141 Lslash lslash x152 OE oe x192 florin x2c6 circumflex caron x2d8 breve dotaccent ring
ogonek tilde hungarumlaut x391 Alpha Beta Gamma x395 Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho x3a3 Sigma Tau Upsilon Phi Chi Psi x3b1
alpha beta gamma delta epsilon zeta eta theta iota kappa lambda x3bd nu xi omicron pi rho sigma1 sigma tau upsilon phi chi psi omega x3d1 theta1 Upsilon1 x3d5
phi1 omega1 x2013 endash emdash x2018 quoteleft quoteright quotesinglbase x201c quotedblleft quotedblright quotedblbase x2020 dagger daggerdbl bullet x2026
ellipsis x2030 perthousand x2032 minute second x2039 guilsinglleft guilsinglright x203e radicalex x2044 fraction x20ac Euro x2111 Ifraktur x2118 weierstrass
x211c Rfraktur x2122 trademark x2122 trademarkserif x2122 trademarksans x2126 Omega x2135 aleph x2190 arrowleft arrowup arrowright x2192 a161 arrowdown
arrowboth x2194 a163 a164 x21b5 carriagereturn x21d0 arrowdblleft arrowdblup arrowdblright arrowdbldown arrowdblboth x2200 universal x2202 partialdiff
existential x2205 emptyset Delta gradient element notelement x220b suchthat x220f product x2211 summation minus x2217 asteriskmath x221a radical x221d
proportional infinity x2220 angle x2227 logicaland logicalor intersection union integral x2234 therefore x223c similar x2245 congruent x2248 approxequal x2260
notequal equivalence x2264 lessequal greaterequal x2282 propersubset propersuperset notsubset x2286 reflexsubset reflexsuperset x2295 circleplus x2297
circlemultiply x22a5 perpendicular x22c5 dotmath x2320 integraltp integralbt x2329 angleleft angleright x239b parenlefttp parenleftex parenleftbt parenrighttp
parenrightex parenrightbt bracketlefttp bracketleftex bracketleftbt bracketrighttp bracketrightex bracketrightbt bracelefttp braceleftmid braceleftbt braceex
bracerighttp bracerightmid bracerightbt integralex arrowhorizex x23d0 arrowvertex x2460 a120 a121 a122 a123 a124 a125 a126 a127 a128 a129 x25a0 a73 x25b2 a76
x25bc a77 x25c6 a78 x25ca lozenge x25cf a71 x25d7 a81 x2605 a35 x260e a4 x261b a11 x261e a12 x2660 spade x2660 a109 x2663 club x2663 a112 x2665 heart x2665
a110 diamond x2666 a111 x2701 a1 a2 a202 a3 x2706 a5 a119 a118 a117 x270c a13 a14 a15 a16 a105 a17 a18 a19 a20 a21 a22 a23 a24 a25 a26 a27 a28 a6 a7 a8 a9 a10
a29 a30 a31 a32 a33 a34 x2729 a36 a37 a38 a39 a40 a41 a42 a43 a44 a45 a46 a47 a48 a49 a50 a51 a52 a53 a54 a55 a56 a57 a58 a59 a60 a61 a62 a63 a64 a65 a66 a67
a68 a69 a70 x274d a72 x274f a74 a203 a75 a204 x2756 a79 x2758 a82 a83 a84 a97 a98 a99 a100 x2761 a101 a102 a103 a104 a106 a107 a108 a89 a90 a93 a94 a91 a92
a205 a85 a206 a86 a87 a88 a95 a96 a130 a131 a132 a133 a134 a135 a136 a137 a138 a139 a140 a141 a142 a143 a144 a145 a146 a147 a148 a149 a150 a151 a152 a153 a154
a155 a156 a157 a158 a159 a160 x2798 a196 a165 a192 a166 a167 a168 a169 a170 a171 a172 a173 a162 a174 a175 a176 a177 a178 a179 a193 a180 a199 a181 a200 a182
x27b1 a201 a183 a184 a197 a185 a194 a198 a186 a195 a187 a188 a189 a190 a191 xf6c3 commaaccent xf8ff apple xfb01 fi fl`;

/** The letter each code stands for in a list written as `CODES` is. */
export function codesOf(list: string): readonly string[] {
  const names = new Array<string>(256).fill('.notdef');
  let code = 0;
  for (const word of list.split(/\s+/)) {
    if (/^\d+$/.test(word)) code = Number(word);
    else names[code++] = word;
  }
  return names;
}
export const STANDARD = codesOf(CODES);

const characters = new Map<string, string>();
let next = 0;
for (const word of NAMES.split(/\s/)) {
  if (/^x[\da-f]+$/.test(word)) next = parseInt(word.slice(1), 16);
  else characters.set(word, String.fromCodePoint(next++));
}

/** The accents a letter's name can end in, as characters that lie over the one before. */
const ACCENTS: Record<string, string> = {
  grave: '\u0300',
  acute: '\u0301',
  circumflex: '\u0302',
  tilde: '\u0303',
  macron: '\u0304',
  breve: '\u0306',
  dotaccent: '\u0307',
  dieresis: '\u0308',
  ring: '\u030a',
  hungarumlaut: '\u030b',
  caron: '\u030c',
  cedilla: '\u0327',
  commaaccent: '\u0327',
  ogonek: '\u0328',
};
/** The letter below the accent, for a name such as `eacute`, and for a plain letter. */
export const letterBelow = (name: string): string | undefined => (name.length === 1 || ACCENTS[name.slice(1)] ? name[0] : undefined);
function composed(name: string): string | undefined {
  if (!letterBelow(name)) return undefined;
  // Romanian has its comma as another accent than the languages before it.
  const accent = /^s.*comma/i.test(name) ? '\u0326' : (ACCENTS[name.slice(1)] ?? '');
  const whole = (name[0] + accent).normalize();
  return whole.length === 1 ? whole : undefined;
}

/** The character a letter's name stands for: `eacute` → é, `uni20AC` → €. */
export function characterOf(name: string): string | undefined {
  const known = characters.get(name) ?? composed(name);
  if (known) return known;
  const coded = /^uni((?:[0-9A-F]{4})+)$/.exec(name)?.[1] ?? /^u([0-9A-F]{4,6})$/.exec(name)?.[1];
  if (coded) {
    const points = name.startsWith('uni') ? (coded.match(/.{4}/g) ?? []) : [coded];
    return String.fromCodePoint(...points.map((point) => parseInt(point, 16)).filter((point) => point <= 0x10ffff));
  }
  // `a.sc` is a form of `a`.
  const cut = name.indexOf('.');
  return cut > 0 ? characterOf(name.slice(0, cut)) : undefined;
}
