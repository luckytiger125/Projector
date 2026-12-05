// 样稿用的假数据：车辆、油卡、物资、印章来自《OA扫码》文档，登记记录是编的。只是样稿用，不进产物。
const NOW = new Date("2026-12-05T10:20:00");
const H = 3600e3;

const DEPTS = ["管理层", "财务管理部", "经营管理部", "综合管理部", "工程管理部", "成本合约部", "质安管理部"];

const CARS = [
  { type: "商务车", plate: "粤L0EF18", card: "0358", use: "公司-商务车（管理）", loc: "公司地下车库 B2-17", km: "412 km", fuel: "不需要", lastBy: "周婷" },
  { type: "SUV", plate: "粤LT956A", card: "1125", use: "气象保障基地项目-SUV", out: { by: "李强", since: NOW - 52 * H, purpose: "气象保障基地项目现场" }, loc: "气象保障基地项目部", km: "238 km", fuel: "需要加油", lastBy: "李强" },
  { type: "皮卡车", plate: "粤LL6R08", card: "1124", use: "文创园项目-皮卡", loc: "文创园项目部门口", km: "186 km", fuel: "需要加油", lastBy: "黄磊" },
  { type: "SUV", plate: "粤L9KU92", card: "2403", use: "城中村项目-SUV", out: { by: "王敏", since: NOW - 3 * H, purpose: "城中村项目踏勘" }, loc: "公司地面停车场 A-03", km: "355 km", fuel: "不需要", lastBy: "陈晓" },
  { type: "皮卡车", plate: "粤LK1U36", card: "2402", use: "城中村项目-皮卡", loc: "城中村项目部", km: "520 km", fuel: "不需要", lastBy: "刘洋" },
  { type: "SUV", plate: "粤LF85626", card: "3589", use: "公司-SUV（管理）", out: { by: "张伟", since: NOW - 26 * H, purpose: "惠州市住建局送审" }, loc: "公司地下车库 B2-09", km: "471 km", fuel: "不需要", lastBy: "周婷" },
  { type: "皮卡车", plate: "粤LFE4999", card: "0357", use: "公司-皮卡（经营）", loc: "公司地面停车场 A-11", km: "96 km", fuel: "需要加油", lastBy: "赵静" },
  { type: "皮卡车", plate: "粤LF85676", card: "0173", use: "公司-皮卡（经营）", loc: "公司地面停车场 A-12", km: "402 km", fuel: "不需要", lastBy: "吴昊" },
];

const CARDS = [
  { card: "0356", use: "主卡", plate: "——", bal: 5000.00, month: 0 },
  { card: "0357", use: "公司-皮卡（经营）", plate: "粤LFE4999", bal: 1236.50, month: 300 },
  { card: "0358", use: "公司-商务车（管理）", plate: "粤L0EF18", bal: 842.00, month: 650 },
  { card: "0359", use: "私车公用", plate: "——", bal: 600.00, month: 200 },
  { card: "0173", use: "公司-皮卡（经营）", plate: "粤LF85676", bal: 1018.40, month: 280 },
  { card: "1124", use: "文创园项目-皮卡", plate: "粤LL6R08", bal: 356.20, month: 520 },
  { card: "1125", use: "气象保障基地项目-SUV", plate: "粤LT956A", bal: 1480.00, month: 320 },
  { card: "2402", use: "城中村项目-皮卡", plate: "粤LK1U36", bal: 920.00, month: 410 },
  { card: "2403", use: "城中村项目-SUV", plate: "粤L9KU92", bal: 268.70, month: 610 },
  { card: "3589", use: "公司-SUV（管理）", plate: "粤LF85626", bal: 1105.30, month: 395 },
];

const SUPPLIES = [
  { name: "笔记本（管理层）", total: 30, left: 20 },
  { name: "笔记本（黑皮）", total: 20, left: 3 },
  { name: "笔记本（普通）", total: 40, left: 20 },
  { name: "红笔", total: 60, left: 40 },
  { name: "黑字笔（0.5）", total: 60, left: 40 },
  { name: "黑字笔（0.38）", total: 20, left: 1 },
  { name: "铅笔", total: 60, left: 50 },
  { name: "橡皮擦", total: 20, left: 15 },
];

const PROJECT_SEALS = {
  城创公司: ["文创园项目章", "气象保障基地项目章", "城中村项目章"],
  城联公司: ["城联-市政配套项目章", "城联-片区更新项目章"],
};

const ARCHIVE_YEARS = [2021, 2022, 2023, 2024, 2025, 2026];

// 当前扫码人还没还的档案
const MY_BORROWS = [
  { year: 2023, title: "城中村改造一期 施工合同", no: "CC-2023-HT-017", due: "2026-12-20" },
  { year: 2024, title: "文创园项目 竣工验收资料", no: "WC-2024-YS-004", due: "2026-12-12" },
];

const fmtMoney = n => n.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hoursSince = t => Math.floor((NOW - t) / H);
const dur = t => { const h = hoursSince(t); return h < 24 ? `${h} 小时` : `${Math.floor(h / 24)} 天 ${h % 24} 小时`; };
const today = () => "2026-12-05";
const nowTime = () => "10:20";

// 假二维码：按文字生成固定的方块图案，样稿里看个样子，扫不出东西
function fakeQR(text, size) {
  const n = 25, c = size / n;
  let seed = 0; for (const ch of text) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
  let r = "";
  const finder = (x, y) => r += `<rect x="${x * c}" y="${y * c}" width="${7 * c}" height="${7 * c}" fill="#1C2733"/><rect x="${(x + 1) * c}" y="${(y + 1) * c}" width="${5 * c}" height="${5 * c}" fill="#fff"/><rect x="${(x + 2) * c}" y="${(y + 2) * c}" width="${3 * c}" height="${3 * c}" fill="#1C2733"/>`;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const inF = (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9);
    if (!inF && rnd() < .48) r += `<rect x="${x * c}" y="${y * c}" width="${c}" height="${c}" fill="#1C2733"/>`;
  }
  finder(0, 0); finder(n - 7, 0); finder(0, n - 7);
  return `<svg class="qr" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="#fff"/>${r}</svg>`;
}

// 打开哪一页：单文件版的总览页用 window.__PRESET 指定，平时看地址后面的 #
const startView = def => window.__PRESET || location.hash.slice(1) || def;
// 改地址里的 #；单文件版放在 iframe 里时改不了，忽略
function setHash(v) { try { history.replaceState(null, "", "#" + v); } catch (e) {} }
