// Zero-dependency i18n for the 541 P experience.
//
// Two languages: English (default) and Simplified Chinese. Every user-visible
// string is authored as an English key plus its Chinese translation; the two
// slots the UI already renders (hero + echo) are filled from here, so call
// sites never need to know which language is active.
//
// Switching reloads the page: the 3D scene, audio graph and UI are all built
// once at boot, so a reload is the cheapest way to guarantee a consistent
// language without touching any module's runtime state.

const STORAGE_KEY = 'sc.lang';
const LANGS = ['en', 'zh'];

function readStored() {
  try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
}
function readQuery() {
  try { return new URLSearchParams(location.search).get('lang'); } catch (e) { return null; }
}

const q = readQuery();
const saved = readStored();
export const LANG = LANGS.includes(q) ? q : (LANGS.includes(saved) ? saved : 'en');
export const isZH = LANG === 'zh';
export const isEN = LANG === 'en';

// English → Simplified Chinese. Keys must match the English copy exactly.
const ZH = {
  // modes / chapters / views
  'Showroom': '展厅',
  'Wind tunnel': '风洞',
  'Track': '赛道',
  'Reveal': '揭幕',
  'Engine start': '启动发动机',
  'Driver’s seat': '驾驶座',
  'Paint': '车漆',
  'Specifications': '技术规格',
  'Hero': '主视角',
  'Profile': '侧面',
  'Rear ¾': '后 3/4',
  'Nose': '车头',
  'Plan': '俯视',
  // cameras
  'Chase': '追车',
  'Cockpit': '座舱',
  'Bonnet': '引擎盖',
  'Bumper': '保险杠',
  'Wheel': '车轮',
  'Trackside': '赛道旁',
  'Orbit': '环绕',
  'Free': '自由',
  'Side': '侧面',
  'Front': '正面',
  'Three-quarter': '三/四侧',
  'Wake': '尾流',
  'Upstream': '上游',
  'Smoke rake': '烟耙',
  // quality / viz / aero / mood
  'Ultra': '极高',
  'High': '高',
  'Medium': '中',
  'Low': '低',
  'Smoke': '烟流',
  'Pressure': '压力',
  'Both': '两者',
  'Laser sheet': '激光片光',
  'Automatic': '自动',
  'Low drag': '低阻',
  'High downforce': '高下压力',
  'Air-brake': '空气刹车',
  'Night': '夜间',
  // help
  'Driving': '驾驶',
  'Throttle': '油门',
  'Brake · reverse': '刹车 · 倒车',
  'Steer': '转向',
  'Handbrake': '手刹',
  'Upshift': '升挡',
  'Downshift': '降挡',
  'Auto · manual': '自动 · 手动',
  'Drive modes': '驾驶模式',
  'Reset': '重置',
  'Car & view': '车辆与视角',
  'Camera': '视角',
  'Lights': '车灯',
  'Horn · blip': '喇叭 · 补油',
  'Photo mode': '拍照模式',
  'Menu': '菜单',
  'Help': '帮助',
  'Zoom': '缩放',
  'Hold to start': '长按启动',
  'Wind −/+': '风速 −/+',
  'Flow view': '流场视图',
  'Right pedal': '右踏板',
  'Left pedal': '左踏板',
  'Paddles': '拨片',
  'Pinch zoom': '双指缩放',
  'Left pad: steer': '左摇杆：转向',
  // atelier drawer / action bar
  'Calipers': '卡钳',
  'Wheels · Stella 67': '轮毂 · Stella 67',
  'Setup': '装备',
  'Livery · race roundels': '涂装 · 赛车圆标',
  'Doors · butterfly': '车门 · 蝴蝶门',
  'Lights · twelve cells': '车灯 · 十二单元',
  'Engine bay light': '发动机舱照明',
  'Mood': '氛围',
  'Doors': '车门',
  'Throttle blip': '补油',
  'Auto-rotate': '自动旋转',
  'Configure': '配置',
  'All': '全部',
  'Close': '关闭',
  'More options': '更多选项',
  'More ↓': '更多 ↓',
  'Engine': '发动机',
  'START': '启动',
  'Start · Stop': '启动 · 停止',
  'Style Room': '造型室',
  'Studio': '影棚',
  // cockpit / wind tunnel
  'Aero': '空气动力学',
  'Wing': '尾翼',
  'Downforce': '下压力',
  'Battery': '电池',
  'e-axle': '电驱桥',
  'Gearbox': '变速箱',
  'Drive mode': '驾驶模式',
  'Hybrid mode': '混动模式',
  'Hybrid': '混动',
  'Dyno': '测功机',
  'Lap': '圈',
  'Best lap': '最快圈',
  'Capture': '拍摄',
  'Exit': '退出',
  'Data': '数据',
  'Wind': '风速',
  'Drag': '阻力',
  'Cp': '压力系数',
  'Readings': '读数',
  'View': '显示',
  'Wing mode': '尾翼模式',
  'peak deceleration': '峰值减速度',
  'Downforce vs speed': '下压力随速度',
  'Wind speed': '风速',
  'Yaw': '偏航角',
  'Air-brake': '空气刹车',
  'Transmission': '变速箱',
  'Auto': '自动',
  'Manual': '手动',
  'Collapse': '收起',
  'Expand': '展开',
  'Sector': '赛段',
  'Last': '上一圈',
  'Reset': '重置',
  'throttle': '油门',
  'brake': '刹车',
  'steer': '转向',
  'gears': '挡位',
  'auto': '自动',
  'manual': '手动',
  'camera': '视角',
  'modes': '模式',
  'help': '帮助',
  'Steer': '转向',
  'Upshift': '升挡',
  'Downshift': '降挡',
  'tyre': '轮胎',
  'brake °C': '刹车 °C',
  'slip': '滑移',
  'load': '载荷',
  'Throttle': '油门',
  'Brake': '刹车',
  'Wind Tunnel': '风洞',
  'TEST N°': '试验编号 ',
  'WIND TUNNEL': '风洞',
  'AERODYNAMICS DEPT': '空气动力学部门',
  'EMILIA': '艾米利亚',
  'The prototype returns.': '原型归来。',
  'LAUNCH': '弹射',
  'Front': '前',
  'Rear': '后',
  'Balance': '配平',
  'Drag power': '阻力功率',
  'Side force': '侧向力',
  // spec sheet
  'Layout': '架构',
  'Displacement': '排量',
  'Per cylinder': '单缸排量',
  'Max power': '最大功率',
  'Power peak': '功率峰值转速',
  'Specific output': '升功率',
  'Max torque': '最大扭矩',
  'Limiter': '断油转速',
  'Front e-axle · motor peak': '前电驱桥 · 电机峰值',
  'Pack discharge': '电池放电',
  'Regen charge (pulse)': '回收充电（脉冲）',
  'e-axle cut-off': '电驱桥断开',
  'System': '系统',
  'Shift (Race)': '换挡（赛道）',
  'Final drive': '主减速比',
  'Performance': '性能',
  'Braking': '制动',
  'Lateral': '侧向',
  'Weight/power': '功重比',
  'Dimensions & weights': '尺寸与重量',
  'Wheelbase': '轴距',
  'Tracks F/R': '轮距 前/后',
  'Mass incl. driver': '含驾驶员质量',
  'Distribution F/R': '前后配重',
  'Chassis': '底盘',
  'Tyres F / R': '轮胎 前/后',
  'Carbon-ceramic': '碳陶刹车',
  'Rear steer': '后轮转向',
  'System power': '系统功率',
  'Top speed (limited)': '极速（限速）',
  'Redline': '红线转速',
  'Aero · downforce at 250 km/h': '空气动力学 · 250 km/h 下压力',
  'Type': '类型',
  // help / menu
  'Resume': '继续',
  'Help & controls': '帮助与操作',
  'Reset car': '重置车辆',
  'Paused': '已暂停',
  'Quality': '画质',
  'Chapters': '章节',
  'Touch': '触屏',
  'Keyboard': '键盘',
  'Keyboard, cont.': '键盘（续）',
  'Controller': '手柄',
  'Metallic': '金属漆',
  'Solid': '素色',
  'Reset to track': '重置到赛道',
  'Telemetry': '遥测',
  'Cycle camera': '切换视角',
  'Throttle blip': '补油',
  'Hold: engine start': '长按：启动发动机',
  'Skip a cinematic': '跳过过场',
  'Focal length · photo': '焦距 · 拍照',
  'Shutter · photo': '快门 · 拍照',
  'Wing mode': '尾翼模式',
  'Look around': '环视',
  'first timed lap': '首个计时圈',
  'metallic flake': '金属闪粉',
  'solid': '素色',
};

export function zhOf(en) { return ZH[en] !== undefined ? ZH[en] : en; }

/** Hero text: English by default, Chinese when the Chinese UI is active. */
export const A = (en, zh = zhOf(en)) => (isZH ? zh : en);
/** Echo text: the other language. */
export const B = (en, zh = zhOf(en)) => (isZH ? en : zh);
/** Pair compatible with the existing { it, en } consumers. */
export const L = (en, zh = zhOf(en)) => ({ it: A(en, zh), en: B(en, zh) });
/** Pair compatible with the existing [primary, echo] arrays. */
export const L2 = (en, zh = zhOf(en)) => [A(en, zh), B(en, zh)];

export function setLang(lang) {
  const next = LANGS.includes(lang) ? lang : 'en';
  try { localStorage.setItem(STORAGE_KEY, next); } catch (e) { /* private mode */ }
  try {
    const url = new URL(location.href);
    url.searchParams.set('lang', next);
    location.replace(url.toString());
  } catch (e) {
    location.reload();
  }
}

export function toggleLang() { setLang(isZH ? 'en' : 'zh'); }

/** Switch button label: shows the language you would switch to. */
export const LANG_TOGGLE_LABEL = isZH ? 'EN' : '中文';

export function applyDocumentLang() {
  try {
    document.documentElement.lang = isZH ? 'zh-CN' : 'en';
    document.title = isZH ? '541 P — 概念跑车' : '541 P — Concept Sports Car';
  } catch (e) { /* ignore */ }
}
