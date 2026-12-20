import { toPinyinInitials } from "../../lib/pinyin-match";

/**
 * 常用业务词汇及多音字全拼词典（覆盖高频工程、合同、结算、付款、报销、采购、状态与单据词）。
 */
const BUSINESS_FULL_PINYIN_TERMS: ReadonlyArray<readonly [string, string]> = [
  ["合同", "hetong"],
  ["结算", "jiesuan"],
  ["付款", "fukuan"],
  ["报销", "baoxiao"],
  ["费用", "feiyong"],
  ["零星采购", "lingxingcaigou"],
  ["零星材料", "lingxingcailiao"],
  ["零星", "lingxing"],
  ["综合采购", "zonghecaigou"],
  ["综合", "zonghe"],
  ["采购", "caigou"],
  ["资料", "ziliao"],
  ["归档", "guidang"],
  ["项目", "xiangmu"],
  ["审批", "shenpi"],
  ["已通过", "yitongguo"],
  ["通过", "tongguo"],
  ["已生效", "yishengxiao"],
  ["生效", "shengxiao"],
  ["已驳回", "yibohui"],
  ["驳回", "bohui"],
  ["已退回", "yituihui"],
  ["退回", "tuihui"],
  ["已撤回", "yichehui"],
  ["撤回", "chehui"],
  ["草稿", "caogao"],
  ["待付", "daifu"],
  ["已付", "yifu"],
  ["未付", "weifu"],
  ["实付", "shifu"],
  ["暂支", "zanzhi"],
  ["借款", "jiekuan"],
  ["备用金", "beiyongjin"],
  ["差旅", "chailv"],
  ["办公", "bangong"],
  ["设备", "shebei"],
  ["材料", "cailiao"],
  ["钢筋", "gangjin"],
  ["钢材", "gangcai"],
  ["水泥", "shuini"],
  ["混凝土", "hunningtu"],
  ["商砼", "shangtong"],
  ["劳务", "laowu"],
  ["分包", "fenbao"],
  ["施工", "shigong"],
  ["工程", "gongcheng"],
  ["供应商", "gongyingshang"],
  ["相对方", "xiangduifang"],
  ["凭证", "pingzheng"],
  ["发票", "fapiao"],
  ["收款", "shoukuan"],
  ["财务", "caiwu"],
  ["会计", "kuaiji"],
  ["出纳", "chuna"],
  ["预算", "yusuan"],
  ["用印", "yongyin"],
  ["补充协议", "buchongxieyi"],
  ["公司", "gongsi"],
  ["日常", "richang"],
  ["往来", "wanglai"],
  ["对账", "duizhang"],
  ["清分", "qingfen"],
  ["扣款", "koukuan"],
  ["退款", "tuikuan"],
  ["互转", "huzhuan"],
  ["调剂", "tiaoji"],
  ["核验", "heyan"],
  ["复核", "fuhe"],
  ["办结", "banjie"],
  ["昆明", "kunming"],
  ["云南", "yunnan"],
  ["四川", "sichuan"]
];

/**
 * 标准普通话全拼声韵母边界表（按 Intl.Collator("zh-CN") 拼音顺序升序排列）。
 */
const PINYIN_SYLLABLE_BOUNDARIES: ReadonlyArray<readonly [string, string]> = [
  ["a", "阿"], ["ai", "哀"], ["an", "安"], ["ang", "肮"], ["ao", "凹"],
  ["ba", "八"], ["bai", "白"], ["ban", "班"], ["bang", "帮"], ["bao", "包"],
  ["bei", "杯"], ["ben", "奔"], ["beng", "崩"], ["bi", "逼"], ["bian", "边"],
  ["biao", "标"], ["bie", "憋"], ["bin", "宾"], ["bing", "冰"], ["bo", "拨"], ["bu", "不"],
  ["ca", "擦"], ["cai", "猜"], ["can", "餐"], ["cang", "仓"], ["cao", "操"],
  ["ce", "册"], ["cen", "岑"], ["ceng", "层"], ["cha", "插"], ["chai", "拆"],
  ["chan", "搀"], ["chang", "昌"], ["chao", "抄"], ["che", "车"], ["chen", "尘"],
  ["cheng", "称"], ["chi", "吃"], ["chong", "充"], ["chou", "抽"], ["chu", "出"],
  ["chuai", "揣"], ["chuan", "川"], ["chuang", "窗"], ["chui", "吹"], ["chun", "春"],
  ["chuo", "戳"], ["ci", "疵"], ["cong", "聪"], ["cou", "凑"], ["cu", "粗"],
  ["cuan", "蹿"], ["cui", "催"], ["cun", "村"], ["cuo", "搓"],
  ["da", "搭"], ["dai", "呆"], ["dan", "单"], ["dang", "当"], ["dao", "刀"],
  ["de", "德"], ["deng", "登"], ["di", "低"], ["dian", "颠"], ["diao", "刁"],
  ["die", "爹"], ["ding", "丁"], ["diu", "丢"], ["dong", "东"], ["dou", "兜"],
  ["du", "都"], ["duan", "端"], ["dui", "堆"], ["dun", "吨"], ["duo", "多"],
  ["e", "鹅"], ["en", "恩"], ["er", "儿"],
  ["fa", "发"], ["fan", "翻"], ["fang", "方"], ["fei", "飞"], ["fen", "分"],
  ["feng", "风"], ["fo", "佛"], ["fou", "否"], ["fu", "夫"],
  ["ga", "嘎"], ["gai", "该"], ["gan", "干"], ["gang", "刚"], ["gao", "高"],
  ["ge", "哥"], ["gei", "给"], ["gen", "根"], ["geng", "耕"], ["gong", "工"],
  ["gou", "沟"], ["gu", "姑"], ["gua", "瓜"], ["guai", "乖"], ["guan", "关"],
  ["guang", "光"], ["gui", "归"], ["gun", "滚"], ["guo", "锅"],
  ["ha", "哈"], ["hai", "孩"], ["han", "酣"], ["hang", "夯"], ["hao", "蒿"],
  ["he", "喝"], ["hei", "黑"], ["hen", "痕"], ["heng", "亨"], ["hong", "轰"],
  ["hou", "侯"], ["hu", "呼"], ["hua", "花"], ["huai", "怀"], ["huan", "欢"],
  ["huang", "荒"], ["hui", "灰"], ["hun", "昏"], ["huo", "豁"],
  ["ji", "击"], ["jia", "加"], ["jian", "尖"], ["jiang", "江"], ["jiao", "交"],
  ["jie", "阶"], ["jin", "斤"], ["jing", "京"], ["jiong", "窘"], ["jiu", "纠"],
  ["ju", "居"], ["juan", "捐"], ["jue", "撅"], ["jun", "军"],
  ["ka", "咖"], ["kai", "开"], ["kan", "刊"], ["kang", "康"], ["kao", "考"],
  ["ke", "科"], ["ken", "肯"], ["keng", "坑"], ["kong", "空"], ["kou", "抠"],
  ["ku", "枯"], ["kua", "夸"], ["kuai", "快"], ["kuan", "宽"], ["kuang", "筐"],
  ["kui", "亏"], ["kun", "昆"], ["kuo", "扩"],
  ["la", "拉"], ["lai", "来"], ["lan", "兰"], ["lang", "郎"], ["lao", "捞"],
  ["le", "勒"], ["lei", "雷"], ["leng", "棱"], ["li", "哩"], ["lia", "俩"],
  ["lian", "联"], ["liang", "良"], ["liao", "撩"], ["lie", "列"], ["lin", "林"],
  ["ling", "拎"], ["liu", "溜"], ["long", "龙"], ["lou", "楼"], ["lu", "卢"],
  ["lv", "驴"], ["luan", "乱"], ["lue", "略"], ["lun", "伦"], ["luo", "罗"],
  ["ma", "妈"], ["mai", "埋"], ["man", "蛮"], ["mang", "忙"], ["mao", "猫"],
  ["me", "么"], ["mei", "眉"], ["men", "门"], ["meng", "蒙"], ["mi", "咪"],
  ["mian", "棉"], ["miao", "苗"], ["mie", "灭"], ["min", "民"], ["ming", "明"],
  ["miu", "谬"], ["mo", "摸"], ["mou", "谋"], ["mu", "母"],
  ["na", "拿"], ["nai", "乃"], ["nan", "男"], ["nang", "囊"], ["nao", "挠"],
  ["ne", "呢"], ["nei", "内"], ["nen", "嫩"], ["neng", "能"], ["ni", "妮"],
  ["nian", "年"], ["niang", "娘"], ["niao", "鸟"], ["nie", "捏"], ["nin", "您"],
  ["ning", "宁"], ["niu", "牛"], ["nong", "农"], ["nu", "奴"], ["nv", "女"],
  ["nuan", "暖"], ["nue", "虐"], ["nuo", "挪"],
  ["o", "哦"], ["ou", "欧"],
  ["pa", "啪"], ["pai", "拍"], ["pan", "潘"], ["pang", "乓"], ["pao", "抛"],
  ["pei", "胚"], ["pen", "喷"], ["peng", "烹"], ["pi", "批"], ["pian", "篇"],
  ["piao", "飘"], ["pie", "撇"], ["pin", "拼"], ["ping", "乒"], ["po", "坡"],
  ["pou", "剖"], ["pu", "扑"],
  ["qi", "七"], ["qia", "掐"], ["qian", "千"], ["qiang", "枪"], ["qiao", "敲"],
  ["qie", "切"], ["qin", "亲"], ["qing", "青"], ["qiong", "穷"], ["qiu", "秋"],
  ["qu", "区"], ["quan", "圈"], ["que", "缺"], ["qun", "群"],
  ["ran", "然"], ["rang", "瓤"], ["rao", "饶"], ["re", "热"], ["ren", "人"],
  ["reng", "扔"], ["ri", "日"], ["rong", "荣"], ["rou", "柔"], ["ru", "如"],
  ["ruan", "软"], ["rui", "锐"], ["run", "润"], ["ruo", "若"],
  ["sa", "撒"], ["sai", "腮"], ["san", "三"], ["sang", "桑"], ["sao", "骚"],
  ["se", "色"], ["sen", "森"], ["seng", "僧"], ["sha", "杀"], ["shai", "筛"],
  ["shan", "山"], ["shang", "伤"], ["shao", "烧"], ["she", "奢"], ["shen", "申"],
  ["sheng", "升"], ["shi", "诗"], ["shou", "收"], ["shu", "书"], ["shua", "刷"],
  ["shuai", "衰"], ["shuan", "栓"], ["shuang", "双"], ["shui", "谁"], ["shun", "顺"],
  ["shuo", "说"], ["si", "丝"], ["song", "松"], ["sou", "搜"], ["su", "苏"],
  ["suan", "酸"], ["sui", "虽"], ["sun", "孙"], ["suo", "缩"],
  ["ta", "他"], ["tai", "胎"], ["tan", "坍"], ["tang", "汤"], ["tao", "涛"],
  ["te", "特"], ["teng", "疼"], ["ti", "梯"], ["tian", "天"], ["tiao", "挑"],
  ["tie", "贴"], ["ting", "厅"], ["tong", "通"], ["tou", "偷"], ["tu", "凸"],
  ["tuan", "湍"], ["tui", "推"], ["tun", "吞"], ["tuo", "托"],
  ["wa", "挖"], ["wai", "歪"], ["wan", "弯"], ["wang", "汪"], ["wei", "威"],
  ["wen", "温"], ["weng", "翁"], ["wo", "窝"], ["wu", "乌"],
  ["xi", "西"], ["xia", "虾"], ["xian", "先"], ["xiang", "乡"], ["xiao", "肖"],
  ["xie", "歇"], ["xin", "心"], ["xing", "星"], ["xiong", "兄"], ["xiu", "休"],
  ["xu", "虚"], ["xuan", "宣"], ["xue", "靴"], ["xun", "勋"],
  ["ya", "压"], ["yan", "烟"], ["yang", "央"], ["yao", "腰"], ["ye", "耶"],
  ["yi", "一"], ["yin", "因"], ["ying", "应"], ["yo", "哟"], ["yong", "拥"],
  ["you", "优"], ["yu", "迂"], ["yuan", "冤"], ["yue", "约"], ["yun", "晕"],
  ["za", "匝"], ["zai", "灾"], ["zan", "咱"], ["zang", "脏"], ["zao", "遭"],
  ["ze", "则"], ["zei", "贼"], ["zen", "怎"], ["zeng", "增"], ["zha", "渣"],
  ["zhai", "摘"], ["zhan", "占"], ["zhang", "张"], ["zhao", "招"], ["zhe", "遮"],
  ["zhen", "真"], ["zheng", "争"], ["zhi", "之"], ["zhong", "中"], ["zhou", "周"],
  ["zhu", "朱"], ["zhua", "抓"], ["zhuai", "拽"], ["zhuan", "专"], ["zhuang", "装"],
  ["zhui", "追"], ["zhun", "准"], ["zhuo", "桌"], ["zi", "资"], ["zong", "宗"],
  ["zou", "邹"], ["zu", "租"], ["zuan", "钻"], ["zui", "嘴"], ["zun", "尊"], ["zuo", "作"]
];

const CJK_RE = /[\u4e00-\u9fff]/u;
const ASCII_ALNUM_RE = /[a-z0-9]/iu;
const MAX_CACHE_SIZE = 2000;

let cachedCollator: Intl.Collator | null | undefined;
const fullPinyinCache = new Map<string, string>();
const charPinyinCache = new Map<string, string>();

function getZhCollator(): Intl.Collator | null {
  if (cachedCollator !== undefined) return cachedCollator;
  try {
    cachedCollator = new Intl.Collator("zh-CN");
  } catch {
    cachedCollator = null;
  }
  return cachedCollator;
}

function getCharFullPinyin(char: string): string {
  if (!char) return "";
  if (ASCII_ALNUM_RE.test(char)) return char.toLowerCase();
  if (!CJK_RE.test(char)) return "";

  const hit = charPinyinCache.get(char);
  if (hit !== undefined) return hit;

  const collator = getZhCollator();
  if (!collator) return "";

  let low = 0;
  let high = PINYIN_SYLLABLE_BOUNDARIES.length - 1;
  let matched = "";
  while (low <= high) {
    const mid = (low + high) >> 1;
    const entry = PINYIN_SYLLABLE_BOUNDARIES[mid]!;
    if (collator.compare(char, entry[1]) >= 0) {
      matched = entry[0];
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  charPinyinCache.set(char, matched);
  return matched;
}

export function toFullPinyin(text: string): string {
  if (!text) return "";
  const hit = fullPinyinCache.get(text);
  if (hit !== undefined) return hit;

  let remaining = text.toLowerCase();
  const extraParts: string[] = [];
  for (const [term, pinyin] of BUSINESS_FULL_PINYIN_TERMS) {
    if (remaining.includes(term)) {
      extraParts.push(pinyin);
      remaining = remaining.replaceAll(term, ` ${pinyin} `);
    }
  }

  let converted = "";
  for (const ch of remaining) {
    converted += getCharFullPinyin(ch);
  }

  const combined = extraParts.length ? `${converted} ${extraParts.join(" ")}` : converted;
  if (fullPinyinCache.size >= MAX_CACHE_SIZE) {
    fullPinyinCache.clear();
  }
  fullPinyinCache.set(text, combined);
  return combined;
}

export interface SearchablePinyinIndex {
  lower: string;
  initials: string;
  fullPinyin: string;
}

export function buildSearchablePinyinIndex(text: string): SearchablePinyinIndex {
  const lower = text.toLowerCase();
  return {
    lower,
    initials: toPinyinInitials(lower),
    fullPinyin: toFullPinyin(lower)
  };
}

export function matchesSearchTermsWithPinyin(
  index: SearchablePinyinIndex,
  terms: readonly string[]
): boolean {
  return terms.every((term) => {
    if (!term) return true;
    if (index.lower.includes(term)) return true;
    const compact = term.replace(/[^a-z0-9\u4e00-\u9fff]/giu, "");
    if (!compact) return index.lower.includes(term);
    if (index.initials.includes(compact)) return true;
    if (index.fullPinyin.includes(compact)) return true;
    return false;
  });
}
