// 东方沙雕AI机器人插件 - 文件名：dongfang_ai_bot.js
// 适配TRSS Yunzai+Lagrange | 管理员功能仅私聊 | 普通用户群内查好感 | 禁用普通用户记忆功能
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import fetch from 'node-fetch';

// ========== 环境与路径配置 ==========
let __dirname;
if (typeof __dirname === 'undefined') {
  __dirname = path.dirname(fileURLToPath(import.meta.url));
}
const configPath = path.join(__dirname, 'dongfang_bot_config.json');
const logDir = path.join(__dirname, 'dongfang_bot_logs');
const replyLibDir = path.join(__dirname, 'dongfang_reply_lib');
const commonQuotaPath = path.join(replyLibDir, 'common_quota.json');

// ========== 默认配置项 ==========
let config = {
  guideStep: 1,        // 首次引导步骤
  botQQ: "",           // 机器人QQ号
  adminQQ: "",         // 管理员QQ号
  maxNormalHistory: 10,// 普通记忆存储上限
  currentPersona: "灵梦",// 默认人设
  personas: {          // 人设库
    灵梦: "博丽神社巫女，傲娇毒舌，张口催香火钱",
    魔理沙: "雾雨魔法使，俏皮捣蛋，爱偷魔法书",
    早苗: "东风谷早苗，元气活泼，张口闭口奇迹",
    咲夜: "红魔馆女仆，冷静干练，一口一个大小姐"
  },
  memory: {},          // 用户记忆存储
  maxLogCount: 5,      // 日志保留数量
  // 好感度核心配置（上限100/超时扣2/5聊+1）
  favorConfig: {
    addThreshold: 5,
    timeoutPenalty: 2,
    timeout: 86400000,
    quotaReduce: 2,
    min: 0,
    max: 100,
    levels: [
      { name: "陌生", min: 0, max: 20 },
      { name: "熟悉", min: 21, max: 50 },
      { name: "友好", min: 51, max: 90 },
      { name: "亲密", min: 91, max: 100 }
    ]
  },
  userFavor: {},       // 用户好感度存储
  // AI接口配置（LongCat）
  api: {
    type: "longcat",
    key: "",
    url: "https://api.longcat.chat/openai",
    model: "LongCat-Flash-Chat",
    dailyQuota: 500000,
    warnThreshold: 50000,
    cacheTime: 3600000,
    lastQueryTime: 0,
    remainingTokens: 500000
  },
  // 自动标记配置
  autoMark: {
    enable: true,
    keywords: ["香火钱", "符卡", "红魔馆", "笨蛋妖精"],
    minLength: 15,
    autoMarkWhitelist: [],
    autoMarkBlacklist: []
  },
  autoMarkLog: [],     // 自动标记日志
  friendProfiles: {},  // 群友档案
  extractRules: {      // 档案提取规则
    nickname: ["叫我", "我是"],
    hobby: ["喜欢", "爱好是"],
    tag: ["口头禅", "外号是"]
  },
  // 主动搭话配置
  chatSetting: {
    probability: 5,
    coolDown: 3600000,
    lastChatTime: 0,
    chatContent: [
      "喂！你们聊这么嗨，都忘了交香火钱啦！",
      "路过路过！有没有人要去红魔馆偷蛋糕？算我一个！",
      "【吃瓜】{{nickname}}你们聊的我都听见了！快分享点八卦！"
    ]
  },
  commonQuotaCache: [] // 额度词库缓存
};

// ========== 异步锁机制 ==========
let configLock = false;
let logLock = false;

// ========== 初始化函数 ==========
async function initConfig() {
  try {
    await fs.access(configPath);
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    Object.assign(config, saved);
    // 强制覆盖好感度配置（防止旧数据冲突）
    config.favorConfig = {
      addThreshold: 5,
      timeoutPenalty: 2,
      timeout: 86400000,
      quotaReduce: 2,
      min: 0,
      max: 100,
      levels: [
        { name: "陌生", min: 0, max: 20 },
        { name: "熟悉", min: 21, max: 50 },
        { name: "友好", min: 51, max: 90 },
        { name: "亲密", min: 91, max: 100 }
      ]
    };
    if (!config.userFavor) config.userFavor = {};
    // 补全用户好感度字段
    Object.keys(config.userFavor).forEach(userId => {
      if (!config.userFavor[userId].chatCount) config.userFavor[userId].chatCount = 0;
      if (!config.userFavor[userId].lastChatTime) config.userFavor[userId].lastChatTime = Date.now();
    });
  } catch (err) {
    console.error(`[东方AI] 配置初始化失败，自动生成：${err.message}`);
    await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
  }
}

async function initLogDir() {
  try { await fs.access(logDir); }
  catch (err) { await fs.mkdir(logDir, { recursive: true }); }
}

async function initCommonQuotaLib() {
  try { await fs.access(replyLibDir); }
  catch (err) { await fs.mkdir(replyLibDir, { recursive: true }); }
  try {
    await fs.access(commonQuotaPath);
    const libContent = JSON.parse(await fs.readFile(commonQuotaPath, 'utf8'));
    config.commonQuotaCache = libContent.quota_warn || [];
    console.log(`[东方AI] 共用词库加载成功，共${config.commonQuotaCache.length}句`);
  } catch (err) {
    const defaultLib = { quota_warn: ["💸 额度用完啦！都怪你话太多！"] };
    await fs.writeFile(commonQuotaPath, JSON.stringify(defaultLib, null, 2), 'utf8');
    console.log(`[东方AI] 共用词库缺失，自动生成兜底文件`);
  }
}

// ========== 好感度核心逻辑 ==========
function calcFavorInfo(value) {
  const levels = config.favorConfig.levels;
  let level = levels[0].name;
  let nextLevelNeed = 0;
  let currentLevelIdx = 0;

  for (let i = 0; i < levels.length; i++) {
    if (value >= levels[i].min && value <= levels[i].max) {
      level = levels[i].name;
      currentLevelIdx = i;
      break;
    }
  }

  if (currentLevelIdx >= levels.length - 1) nextLevelNeed = 0;
  else nextLevelNeed = levels[currentLevelIdx + 1].min - value;

  return { level, nextLevelNeed };
}

async function updateUserFavor(userId, type) {
  const now = Date.now();
  if (!config.userFavor[userId]) {
    config.userFavor[userId] = {
      value: config.favorConfig.min,
      level: calcFavorInfo(config.favorConfig.min).level,
      nextLevelNeed: calcFavorInfo(config.favorConfig.min).nextLevelNeed,
      chatCount: 0,
      lastChatTime: now
    };
  }

  const userFavor = config.userFavor[userId];
  // 超时惩罚判断
  if (type !== "timeout" && now - userFavor.lastChatTime > config.favorConfig.timeout) {
    userFavor.value = Math.max(userFavor.value - config.favorConfig.timeoutPenalty, config.favorConfig.min);
    userFavor.chatCount = 0;
    console.log(`[东方AI] 用户${userId}超时未聊，好感度-${config.favorConfig.timeoutPenalty}`);
  }

  // 好感度增减逻辑
  switch (type) {
    case "add":
      userFavor.chatCount += 1;
      if (userFavor.chatCount >= config.favorConfig.addThreshold) {
        userFavor.value = Math.min(userFavor.value + 1, config.favorConfig.max);
        userFavor.chatCount = 0;
        console.log(`[东方AI] 用户${userId}累计${config.favorConfig.addThreshold}聊，好感+1`);
      }
      break;
    case "reduce":
      userFavor.value = Math.max(userFavor.value - config.favorConfig.quotaReduce, config.favorConfig.min);
      break;
    case "set":
      break;
  }

  // 更新等级与存储
  const favorInfo = calcFavorInfo(userFavor.value);
  userFavor.level = favorInfo.level;
  userFavor.nextLevelNeed = favorInfo.nextLevelNeed;
  userFavor.lastChatTime = now;

  if (!configLock) {
    configLock = true;
    try { await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8'); }
    catch (err) { console.error(`[东方AI] 好感度保存失败：${err.message}`); }
    finally { configLock = false; }
  }

  const tip = userFavor.chatCount > 0 ? `，累计${userFavor.chatCount}/${config.favorConfig.addThreshold}聊` : "";
  console.log(`[东方AI] 用户${userId}好感：${userFavor.value}（${userFavor.level}）${tip}`);
}

async function setUserFavor(userId, num) {
  if (!config.userFavor[userId]) {
    config.userFavor[userId] = {
      value: config.favorConfig.min,
      level: calcFavorInfo(config.favorConfig.min).level,
      nextLevelNeed: calcFavorInfo(config.favorConfig.min).nextLevelNeed,
      chatCount: 0,
      lastChatTime: Date.now()
    };
  }
  config.userFavor[userId].value = Math.min(Math.max(num, config.favorConfig.min), config.favorConfig.max);
  const favorInfo = calcFavorInfo(config.userFavor[userId].value);
  config.userFavor[userId].level = favorInfo.level;
  config.userFavor[userId].nextLevelNeed = favorInfo.nextLevelNeed;
  
  if (!configLock) {
    configLock = true;
    try { await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8'); }
    catch (err) { console.error(`[东方AI] 好感度修改失败：${err.message}`); }
    finally { configLock = false; }
  }
}

async function modifyFavorConfig(key, value) {
  if (!Object.keys(config.favorConfig).includes(key)) return false;
  if (typeof config.favorConfig[key] === "number") config.favorConfig[key] = parseInt(value);
  else config.favorConfig[key] = value;
  
  if (!configLock) {
    configLock = true;
    try {
      await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
      return true;
    } catch (err) {
      console.error(`[东方AI] 好感度规则修改失败：${err.message}`);
      return false;
    } finally { configLock = false; }
  }
  return false;
}

function getUserFavor(userId) {
  if (!config.userFavor[userId]) {
    const initInfo = calcFavorInfo(config.favorConfig.min);
    return {
      value: config.favorConfig.min,
      level: initInfo.level,
      nextLevelNeed: initInfo.nextLevelNeed,
      chatCount: 0,
      lastChatTime: Date.now()
    };
  }
  return config.userFavor[userId];
}

// ========== 好感度回复后缀 ==========
function wrapFavorReply(reply, level, persona) {
  const favorSuffix = {
    灵梦: {
      陌生: "（哼，没香火钱还想聊天？）",
      熟悉: "（算你有点意思，再聊两句也行）",
      友好: "（喂，下次记得带点零食来啊）",
      亲密: "（切，也就你能让本巫女陪聊这么久）"
    },
    魔理沙: {
      陌生: "（借你点话题听听，下次带魔法书来换！）",
      熟悉: "（哈哈，你这家伙挺有趣的，再来再来！）",
      友好: "（下次一起去香霖堂偷东西啊，我罩你！）",
      亲密: "（也就你能当我同伙，其他人我才不带呢！）"
    },
    早苗: {
      陌生: "（神奈子大人说，要和陌生人保持距离哦！）",
      熟悉: "（哇，和你聊天好开心！奇迹会眷顾你的！）",
      友好: "（下次一起去神社祈福吧，我请你吃御神签！）",
      亲密: "（你是我最好的朋友啦！神奈子大人都会羡慕的！）"
    },
    咲夜: {
      陌生: "（大小姐说，和陌生人聊天要保持优雅。）",
      熟悉: "（你的话题还算有趣，勉强陪你聊一会儿。）",
      友好: "（需要我泡杯红茶吗？一起聊会儿吧。）",
      亲密: "（也就你能让我放下工作陪聊，大小姐知道了会生气的。）"
    }
  };
  if (reply.includes("💸")) return reply;
  return `${reply} ${favorSuffix[persona][level] || ""}`;
}

// ========== 额度词库获取 ==========
function getQuotaWarnReply() {
  if (config.commonQuotaCache.length === 0) return "💸 额度用完啦！都怪你话太多！";
  return config.commonQuotaCache[Math.floor(Math.random() * config.commonQuotaCache.length)];
}

// ========== 日志功能 ==========
async function writeLog(content, level = "INFO") {
  if (logLock) {
    setTimeout(() => writeLog(content, level), 100);
    return;
  }
  logLock = true;
  try {
    const now = new Date();
    const logFileName = `log_${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}.txt`;
    const logFile = path.join(logDir, logFileName);
    const logContent = `[${now.toLocaleString()}] [${level}] ${content}\n`;
    await fs.appendFile(logFile, logContent, 'utf8');
    // 日志数量限制
    const allLogs = (await fs.readdir(logDir)).filter(f => f.startsWith('log_'));
    if (allLogs.length > config.maxLogCount) {
      const logFiles = allLogs.map(f => ({ file: f, time: Date.parse(f.replace('log_', '').replace('.txt', '')) })).sort((a,b) => a.time - b.time);
      const delFiles = logFiles.slice(0, logFiles.length - config.maxLogCount);
      for (const file of delFiles) await fs.unlink(path.join(logDir, file.file));
    }
  } catch (err) {
    console.error(`[东方AI] 日志写入失败：${err.message}`);
  } finally { logLock = false; }
}

// ========== 错误提示（人设吐槽） ==========
function getErrorTips(errorType, currentPersona) {
  const tipsLib = {
    灵梦: {
      formatErr: "💢 格式错啦！是不是没交香火钱故意找茬？",
      noPersona: "💢 这人设不存在！交香火钱我就考虑！",
      noNum: "💢 数字呢！扩容要填数字，别逼我放符卡！",
      noCmd: "💢 指令看不懂！发菜单看清楚！",
      noAuth: "💢 你不是管理员！想偷神社东西？",
      guideErr: "💢 填错啦！要纯数字QQ/完整API Key！",
      groupAdminForbid: "💢 管理员功能请私聊机器人执行！"
    },
    魔理沙: {
      formatErr: "😈 格式不对！借走你脑子用用？",
      noPersona: "😈 没这人设！去香霖堂借一个？",
      noNum: "😈 没数字怎么扩容？笨蛋！",
      noCmd: "😈 指令啥玩意？发菜单抄作业！",
      noAuth: "😈 没权限！想偷魔法书？",
      guideErr: "😈 填错啦！QQ纯数字/API Key完整！",
      groupAdminForbid: "😈 管理员功能私聊才管用，别在群里喊啦！"
    },
    早苗: {
      formatErr: "✨ 格式错误！这是奇迹的惩罚！",
      noPersona: "✨ 没这人设！发动奇迹变一个？",
      noNum: "✨ 没填数字！扩容要写清楚！",
      noCmd: "✨ 指令看不懂！看奇迹指引！",
      noAuth: "✨ 没权限！神奈子大人说不行！",
      guideErr: "✨ 填错啦！QQ纯数字/API Key完整！",
      groupAdminForbid: "✨ 管理员功能请私聊哦，群里发动不了奇迹！"
    },
    咲夜: {
      formatErr: "😎 格式错误，完美潇洒的我不能接受！",
      noPersona: "😎 这人设不存在，大小姐藏品里没有！",
      noNum: "😎 扩容要数字，完美指令不该错！",
      noCmd: "😎 指令无效，发菜单看列表！",
      noAuth: "😎 没权限，大小姐说无关人士禁止！",
      guideErr: "😎 配置错误，QQ纯数字/API Key完整！",
      groupAdminForbid: "😎 管理员功能仅支持私聊，群内不予响应。"
    }
  };
  return tipsLib[currentPersona]?.[errorType] || tipsLib.灵梦[errorType];
}

// ========== 记忆管理核心函数 ==========
function handleOtherUserMemory(operate, targetQQ, index, newContent, config) {
  targetQQ = targetQQ.toString();
  if (!/^\d{5,13}$/.test(targetQQ)) {
    return getErrorTips("formatErr", config.currentPersona) + "\n正确格式：\n查看他人记忆 QQ号\n删除他人记忆 QQ号\n修改他人记忆 QQ号 序号 新内容";
  }
  if (!config.memory[targetQQ]?.length) return `💢 这家伙还没和我聊过天！`;

  switch (operate) {
    case "view":
      return config.memory[targetQQ].map((m, idx) => {
        const tag = m.type === "key" ? "🔒 关键" : m.type === "user" ? "💬 群友" : "🤖 我";
        return `${idx+1}. ${tag} | ${m.time}：${m.content}`;
      }).join("\n");
    case "delete":
      config.memory[targetQQ] = [];
      return `✅ 已清空${targetQQ}的黑历史！`;
    case "modify":
      const idx = parseInt(index) - 1;
      if (isNaN(idx) || idx < 0 || idx >= config.memory[targetQQ].length) {
        return `💢 序号不存在！发送「查看他人记忆 ${targetQQ}」获取所有记忆序号`;
      }
      if (!newContent) return `💢 新内容不能为空！正确格式：修改他人记忆 QQ号 序号 新内容`;
      config.memory[targetQQ][idx].content = newContent;
      config.memory[targetQQ][idx].time = new Date().toLocaleString();
      const oldType = config.memory[targetQQ][idx].type;
      const typeTag = oldType === "key" ? "🔒 关键记忆" : oldType === "user" ? "💬 普通记忆" : "🤖 机器人记忆";
      return `✅ 已修改${targetQQ}的第${index}条记忆！
类型：${typeTag}
修改后内容：${newContent}`;
    default:
      return getErrorTips("noCmd", config.currentPersona);
  }
}

function shouldAutoMark(userId, msg, config) {
  userId = userId.toString();
  if (config.autoMark.autoMarkBlacklist.includes(userId)) return false;
  if (!config.autoMark.enable) return false;
  if (config.autoMark.autoMarkWhitelist.length && !config.autoMark.autoMarkWhitelist.includes(userId)) return false;
  return config.autoMark.keywords.some(k => msg.includes(k)) || msg.length >= config.autoMark.minLength;
}

async function addMemory(userId, content, type, config, isAutoMark = false) {
  userId = userId.toString();
  if (!config.memory[userId]) config.memory[userId] = [];
  const shortContent = content.length > 50 ? content.slice(0,50)+"..." : content;
  config.memory[userId].push({ type: isAutoMark ? "key" : type, content: shortContent, time: new Date().toLocaleString() });
  if (isAutoMark && type === "user") {
    config.autoMarkLog.push({ userId, content: shortContent, time: new Date().toLocaleString() });
    if (config.autoMarkLog.length > 50) config.autoMarkLog.shift();
  }
  // 普通记忆数量限制
  const normalMem = config.memory[userId].filter(m => m.type !== "key");
  if (normalMem.length > config.maxNormalHistory) {
    const delIdx = config.memory[userId].findIndex(m => m.type !== "key");
    if (delIdx !== -1) config.memory[userId].splice(delIdx, 1);
  }
  if (!configLock) {
    configLock = true;
    try { await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8'); }
    catch (err) { console.error(`[东方AI] 记忆写入失败：${err.message}`); }
    finally { configLock = false; }
  }
}

function extractFriendInfo(userId, msg, config) {
  userId = userId.toString();
  const profile = config.friendProfiles[userId] || { nickname: "", hobbies: [], tags: [], keyMemories: [] };
  const splitRegex = /[,，.!。！;；]/;
  // 提取昵称
  config.extractRules.nickname.forEach(rule => {
    if (msg.includes(rule) && !profile.nickname) {
      profile.nickname = msg.split(rule)[1]?.split(splitRegex)[0]?.trim() || "";
    }
  });
  // 提取喜好
  config.extractRules.hobby.forEach(rule => {
    if (msg.includes(rule)) {
      const hobby = msg.split(rule)[1]?.split(splitRegex)[0]?.trim() || "";
      if (hobby && !profile.hobbies.includes(hobby)) profile.hobbies.push(hobby);
    }
  });
  // 提取标签
  config.extractRules.tag.forEach(rule => {
    if (msg.includes(rule)) {
      const tag = msg.split(rule)[1]?.split(splitRegex)[0]?.trim() || "";
      if (tag && !profile.tags.includes(tag)) profile.tags.push(tag);
    }
  });
  // 保存关键记忆
  if (profile.nickname || profile.hobbies.length || profile.tags.length) {
    const type = profile.nickname ? "昵称" : profile.hobbies.length ? "喜好" : "标签";
    const shortContent = msg.length > 30 ? msg.slice(0,30)+"..." : msg;
    if (!profile.keyMemories.some(m => m.content === shortContent)) {
      profile.keyMemories.push({ content: shortContent, time: new Date().toLocaleString(), type });
    }
  }
  config.friendProfiles[userId] = profile;
  return profile;
}

// ========== 主动搭话逻辑 ==========
async function tryActiveChat(e, config) {
  if (e.message_type !== "group") return null;
  const now = Date.now();
  if (now - config.chatSetting.lastChatTime < config.chatSetting.coolDown) return null;
  if (Math.random() * 100 > config.chatSetting.probability) return null;
  config.chatSetting.lastChatTime = now;
  const userId = e.user_id.toString();
  await updateUserFavor(userId, "add");
  if (!configLock) {
    configLock = true;
    try { await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8'); }
    catch (err) { console.error(`[东方AI] 搭话时间更新失败：${err.message}`); }
    finally { configLock = false; }
  }
  const profile = config.friendProfiles[userId] || {};
  const nickname = profile.nickname || "这位群友";
  const hobbyTips = profile.hobbies.length ? ` 还喜欢${profile.hobbies.join("、")}` : "";
  const randomContent = config.chatSetting.chatContent[Math.floor(Math.random() * config.chatSetting.chatContent.length)];
  return randomContent.replace(/{{nickname}}/g, nickname) + hobbyTips;
}

// ========== LongCat额度查询 ==========
async function queryLongCatQuota(config) {
  const now = Date.now();
  if (now - config.api.lastQueryTime < config.api.cacheTime) return config.api.remainingTokens;
  try {
    const response = await fetch("https://api.longcat.chat/usage", {
      method: "GET",
      headers: { "Authorization": `Bearer ${config.api.key}` }
    });
    if (!response.ok) throw new Error(`状态码${response.status}`);
    const data = await response.json();
    config.api.remainingTokens = data.remaining || config.api.dailyQuota;
    config.api.lastQueryTime = now;
    await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
    await writeLog(`额度查询成功：剩余${config.api.remainingTokens} Tokens`);
  } catch (err) {
    await writeLog(`额度查询失败，用缓存值：${err.message}`, "ERROR");
  }
  return config.api.remainingTokens;
}

// ========== 管理员私聊反馈 ==========
async function sendAdminFeedback(e, userId, remainingTokens, triggerReason) {
  if (!config.adminQQ) return;
  try {
    const userInfo = e.bot.pickUser(userId);
    const userName = userInfo?.nickname || userId;
    const favorInfo = getUserFavor(userId);
    const feedbackMsg = `【额度词库触发反馈】
用户：${userName}（QQ：${userId}）
触发原因：${triggerReason}
当前剩余额度：${remainingTokens} Tokens
用户好感度：${favorInfo.value}（${favorInfo.level}）
累计聊天：${favorInfo.chatCount}/${config.favorConfig.addThreshold}次
触发时间：${new Date().toLocaleString()}`;
    await e.bot.pickFriend(config.adminQQ).sendMsg(feedbackMsg);
  } catch (err) {
    await writeLog(`反馈发送失败：${err.message}`, "ERROR");
  }
}

// ========== AI接口调用 ==========
async function callAIAPI(prompt, persona, userId, e, config) {
  const userFavor = getUserFavor(userId);
  let reply = "";
  // 无API Key触发词库
  if (!config.api.key) {
    reply = getQuotaWarnReply();
    await sendAdminFeedback(e, userId, config.api.remainingTokens, "无API Key");
    await updateUserFavor(userId, "reduce");
    return reply;
  }
  // 额度不足触发词库
  const remaining = await queryLongCatQuota(config);
  if (remaining < config.api.warnThreshold) {
    reply = getQuotaWarnReply();
    await sendAdminFeedback(e, userId, remaining, "额度不足");
    await writeLog(`用户${userId}触发额度词库，剩余${remaining} Tokens`, "WARN");
    await updateUserFavor(userId, "reduce");
    return reply;
  } else {
    // 额度充足，计入聊天次数
    await updateUserFavor(userId, "add");
    if (persona === "灵梦") {
      try {
        const atData = { isAt: false, mentioned: "", memories: "" };
        if (e.message_type === "group" && e.at && e.at === config.botQQ) {
          atData.isAt = true;
          const names = Array.from(e.group?.getMemberMap()?.values() || []).map(m => m.nickname || m.card).filter(n => n);
          for (const name of names) {
            if (prompt.includes(name)) {
              const mems = [];
              Object.keys(config.memory).forEach(qq => {
                config.memory[qq].slice(-2).forEach(m => {
                  if (m.content.includes(name)) mems.push(`${m.type === "user" ? "群友" : "我"}：${m.content}`);
                });
              });
              atData.mentioned = name;
              atData.memories = mems.join("\n") || `暂无${name}的黑历史`;
              break;
            }
          }
        }
        const profile = config.friendProfiles[userId] || {};
        const sysPrompt = `你是东方Project的${persona}，性格${config.personas[persona].split("，")[1]}，回复简短沙雕不超50字。
用户昵称：${profile.nickname || "未知"}
用户喜好：${profile.hobbies.slice(0,2).join("、") || "无"}
提到的人记忆：${atData.memories.slice(0,100)}
${atData.isAt ? "必须回复" : "简短回应"}`;
        const response = await fetch(config.api.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${config.api.key}` },
          body: JSON.stringify({
            model: config.api.model,
            messages: [{ role: "system", content: sysPrompt }, { role: "user", content: prompt.slice(0,100) }],
            temperature: 0.8,
            max_tokens: 100
          })
        });
        if (!response.ok) throw new Error(`API错误${response.status}`);
        const data = await response.json();
        reply = data.choices?.[0]?.message?.content || getQuotaWarnReply();
      } catch (err) {
        await writeLog(`API调用失败：${err.message}`, "ERROR");
        reply = getQuotaWarnReply();
        await sendAdminFeedback(e, userId, remaining, "API调用失败");
        await updateUserFavor(userId, "reduce");
        return reply;
      }
    } else {
      // 非灵梦人设直接返回固定吐槽
      const desc = config.personas[persona];
      reply = `${persona}：${desc.split("，")[Math.floor(Math.random()*desc.split("，").length)]}，你说的「${prompt.slice(0,30)}...」是什么意思？`;
    }
    return wrapFavorReply(reply, userFavor.level, persona);
  }
}

// ========== 首次引导逻辑 ==========
async function handleGuide(e, userId, msg) {
  const guideTips = [
    "❌ 格式错误！灵梦说：要填纯数字机器人QQ！",
    "✅ 机器人QQ设置成功！接下来输管理员QQ！",
    "❌ 格式错误！魔理沙说：QQ号是纯数字！",
    "✅ 管理员QQ设置成功！最后输LongCat API Key！",
    "❌ API Key格式错误！咲夜说：要完整复制！",
    "🎉 配置完成！发送菜单调用功能！"
  ];
  switch (config.guideStep) {
    case 1:
      if (!/^\d{5,13}$/.test(msg)) return guideTips[0];
      config.botQQ = msg;
      config.guideStep = 2;
      break;
    case 2:
      if (!/^\d{5,13}$/.test(msg)) return guideTips[2];
      config.adminQQ = msg;
      config.guideStep = 3;
      break;
    case 3:
      if (!msg || msg.length < 20) return guideTips[4];
      config.api.key = msg;
      config.guideStep = 0;
      break;
    default:
      return "";
  }
  if (!configLock) {
    configLock = true;
    try { await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8'); }
    catch (err) { console.error(`[东方AI] 引导配置写入失败：${err.message}`); }
    finally { configLock = false; }
  }
  return guideTips[config.guideStep * 2];
}

// ========== 主回复逻辑（核心：管理员功能仅私聊） ==========
async function getReply(e) {
  const userId = e.user_id.toString();
  const msg = e.raw_message.trim();
  const isPrivateChat = e.message_type === "private";

  // ========== 管理员专属指令列表 ==========
  const adminOnlyCmds = [
    "菜单", "1", "2", "3", "4", "0", "9", "11", "12", "13", "14", "15", "16", "17", "18", "19", "20",
    "21", "22", "23", "31", "32", "33", "34", "41", "42", "43", "44",
    "查看额度", "刷新词库", "查看好感度", "调整好感度", "修改他人记忆",
    "修改加好感阈值", "修改超时惩罚", "修改词库惩罚", "修改超时时间",
    "标记关键", "取消关键", "查看他人记忆", "删除他人记忆", "设置管理员",
    "标记最新关键", "扩容记忆", "查看我的记忆", "清空我的记忆"
  ];

  // ========== 群聊场景下的权限拦截 ==========
  if (!isPrivateChat) {
    // 管理员在群里发管理指令 → 提示私聊
    if (userId === config.adminQQ && adminOnlyCmds.some(cmd => msg.startsWith(cmd) || msg === cmd)) {
      return getErrorTips("groupAdminForbid", config.currentPersona);
    }
    // 普通用户在群里发管理指令 → 无权限吐槽
    if (adminOnlyCmds.some(cmd => msg.startsWith(cmd) || msg === cmd)) {
      return getErrorTips("noAuth", config.currentPersona);
    }
  }

  // ========== 群友@查好感（群内唯一可用功能） ==========
  if (!isPrivateChat && e.at && e.at === config.botQQ && msg === "查询好感度") {
    const favorInfo = getUserFavor(userId);
    const lastChatTime = new Date(favorInfo.lastChatTime).toLocaleString();
    const timeoutTip = `超过${config.favorConfig.timeout/3600000}小时未聊扣${config.favorConfig.timeoutPenalty}点`;
    return `🎭 你的好感度详情（当前人设：${config.currentPersona}）：
数值：${favorInfo.value}
等级：${favorInfo.level}
距下一级还需：${favorInfo.nextLevelNeed}点
累计聊天：${favorInfo.chatCount}/${config.favorConfig.addThreshold}次（满额+1点）
最后聊天时间：${lastChatTime}
规则提示：${timeoutTip} | 触发词库扣${config.favorConfig.quotaReduce}点`;
  }

  // ========== 仅私聊场景处理管理员指令 ==========
  if (!isPrivateChat) return "";

  // ========== 首次引导流程 ==========
  if (config.guideStep !== 0) {
    return handleGuide(e, userId, msg);
  }

  // ========== 管理员权限校验（仅私聊） ==========
  if (userId !== config.adminQQ) {
    return getErrorTips("noAuth", config.currentPersona);
  }

  // ========== 管理员功能：好感度管理 ==========
  if (msg.startsWith("查看好感度")) {
    const targetQQ = msg.split(" ")[1];
    if (!targetQQ || !/^\d{5,13}$/.test(targetQQ)) return getErrorTips("formatErr", config.currentPersona);
    const favorInfo = getUserFavor(targetQQ);
    const lastChatTime = new Date(favorInfo.lastChatTime).toLocaleString();
    return `🎭 用户${targetQQ}好感度详情：
数值：${favorInfo.value}
等级：${favorInfo.level}
距下一级还需：${favorInfo.nextLevelNeed}点
累计聊天：${favorInfo.chatCount}/${config.favorConfig.addThreshold}次
最后聊天时间：${lastChatTime}
当前规则：${config.favorConfig.addThreshold}聊+1 | 超时${config.favorConfig.timeout/3600000}h-${config.favorConfig.timeoutPenalty} | 词库-${config.favorConfig.quotaReduce}`;
  }

  if (msg.startsWith("调整好感度")) {
    const [_, targetQQ, numStr] = msg.split(" ");
    if (!targetQQ || !numStr || !/^\d{5,13}$/.test(targetQQ) || isNaN(numStr)) return getErrorTips("formatErr", config.currentPersona);
    const num = parseInt(numStr);
    await setUserFavor(targetQQ, num);
    const favorInfo = getUserFavor(targetQQ);
    return `✅ 用户${targetQQ}好感度调整成功！
当前数值：${favorInfo.value}
当前等级：${favorInfo.level}`;
  }

  // ========== 管理员功能：好感度规则修改 ==========
  if (msg.startsWith("修改加好感阈值")) {
    const num = parseInt(msg.split(" ")[1]);
    if (isNaN(num) || num < 1) return getErrorTips("formatErr", config.currentPersona);
    const res = await modifyFavorConfig("addThreshold", num);
    return res ? `✅ 加好感聊天阈值修改成功！当前：${num}聊+1点` : "❌ 修改失败！";
  }

  if (msg.startsWith("修改超时惩罚")) {
    const num = parseInt(msg.split(" ")[1]);
    if (isNaN(num) || num < 0) return getErrorTips("formatErr", config.currentPersona);
    const res = await modifyFavorConfig("timeoutPenalty", num);
    return res ? `✅ 超时惩罚点数修改成功！当前：超时扣${num}点` : "❌ 修改失败！";
  }

  if (msg.startsWith("修改词库惩罚")) {
    const num = parseInt(msg.split(" ")[1]);
    if (isNaN(num) || num < 0) return getErrorTips("formatErr", config.currentPersona);
    const res = await modifyFavorConfig("quotaReduce", num);
    return res ? `✅ 词库惩罚点数修改成功！当前：触发词库扣${num}点` : "❌ 修改失败！";
  }

  if (msg.startsWith("修改超时时间")) {
    const hours = parseInt(msg.split(" ")[1]);
    if (isNaN(hours) || hours < 1) return getErrorTips("formatErr", config.currentPersona);
    const ms = hours * 3600000;
    const res = await modifyFavorConfig("timeout", ms);
    return res ? `✅ 超时时间修改成功！当前：${hours}小时未聊触发惩罚` : "❌ 修改失败！";
  }

  // ========== 管理员功能：基础配置 ==========
  if (msg === "设置管理员") {
    config.adminQQ = userId;
    await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
    await writeLog(`管理员绑定：${userId}`);
    return "✅ 管理员绑定成功！发送菜单调用功能！";
  }

  if (msg === "查看额度") {
    const remaining = await queryLongCatQuota(config);
    const status = remaining < config.api.warnThreshold ? "⚠️ 已触发词库" : "✅ 额度充足";
    return `🎭 LongCat额度信息：
每日总额度：${config.api.dailyQuota} Tokens
当前剩余：${remaining} Tokens
预警阈值：${config.api.warnThreshold} Tokens
状态：${status}`;
  }

  if (msg === "刷新词库") {
    await initCommonQuotaLib();
    return `✅ 共用词库刷新成功！当前共${config.commonQuotaCache.length}句`;
  }

  // ========== 管理员功能：记忆管理 ==========
  if (msg.startsWith("查看他人记忆")) {
    const targetQQ = msg.split(" ")[1];
    return handleOtherUserMemory("view", targetQQ, "", "", config);
  }

  if (msg.startsWith("删除他人记忆")) {
    const targetQQ = msg.split(" ")[1];
    const res = handleOtherUserMemory("delete", targetQQ, "", "", config);
    if (!configLock && res.includes("✅")) {
      configLock = true;
      try { await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8'); }
      catch (err) { console.error(`[东方AI] 记忆删除失败：${err.message}`); }
      finally { configLock = false; }
    }
    return res;
  }

  if (msg.startsWith("修改他人记忆")) {
    const [_, targetQQ, index, ...newContentArr] = msg.split(" ");
    const newContent = newContentArr.join(" ");
    const res = handleOtherUserMemory("modify", targetQQ, index, newContent, config);
    if (!configLock && res.includes("✅")) {
      configLock = true;
      try { await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8'); }
      catch (err) { console.error(`[东方AI] 记忆修改失败：${err.message}`); }
      finally { configLock = false; }
    }
    return res;
  }

  // ========== 管理员功能：菜单逻辑 ==========
  switch (msg) {
    case "菜单":
      return `【👑 当前人设：${config.currentPersona} 👑】
✨===== 东方沙雕机器人指令中心 =====✨
【1】 式神录管理 → 记忆查看/标记/修改/删除
【2】 角色卡工坊 → 人设新增/切换
【3】 结界控制台 → 日志/自动标记/搭话设置
【4】 好感度规则配置 → 阈值/惩罚/时间快捷修改+用户好感调整
【查看额度】→ 查询LongCat API剩余Tokens
【刷新词库】→ 更新共用额度吐槽词库
【0】 退出菜单
💢 灵梦：磨磨蹭蹭的！选完赶紧交香火钱！`;
    
    case "1":
      return `📜===== 式神录管理 =====📜
【11】 查看我的记忆 → 看机器人存储的自身聊天记录
【12】 标记最新关键 → 锁死最新聊天记录为🔒关键记忆
【14】 标记指定关键 → 格式：标记关键 序号
【15】 取消指定关键 → 格式：取消关键 序号
【16】 查看他人记忆 → 格式：查看他人记忆 QQ号
【17】 删除他人记忆 → 格式：删除他人记忆 QQ号
【18】 修改他人记忆 → 格式：修改他人记忆 QQ号 序号 新内容
【20】 扩容记忆 → 格式：扩容 数字（1-100）
【13】 清空我的记忆 → 一键删除自身所有聊天记录
【9】 返回主菜单`;
    
    case "2":
      return `🎭===== 角色卡工坊 =====📜
【21】 新增人设 → 格式：拐 人设名 性格描述（例：拐 魔理沙 俏皮捣蛋爱偷书）
【22】 查看所有人设 → 列出已添加的所有角色列表
【23】 切换人设 → 格式：换 人设名（例：换 咲夜）
【9】 返回主菜单
😈 魔理沙：没喜欢的人设？去香霖堂借一个啊！`;
    
    case "3":
      return `🛡️===== 结界控制台 =====📜
【31】 查看操作日志 → 查看插件最新5条运行日志
【32】 自动标记设置 → 开关/关键词/黑白名单配置
【33】 群友档案管理 → 查看/编辑群友昵称、喜好标签
【34】 主动搭话设置 → 调整群内主动搭话概率/添加搭话文案
【9】 返回主菜单
✨ 早苗：发动奇迹！让机器人更懂你！`;
    
    case "4":
      return `🔧===== 好感度规则配置中心 =====🔧
【41】 查看当前规则 → 查看好感度阈值/惩罚/等级等所有参数
【42】 修改加好感阈值 → 格式：修改加好感阈值 数字（例：修改加好感阈值 5）
【43】 修改惩罚规则 → 格式：修改超时惩罚/词库惩罚 数字（例：修改超时惩罚 2）
【44】 修改超时时间 → 格式：修改超时时间 小时数（例：修改超时时间 24）
【查看好感度】→ 格式：查看好感度 QQ号
【调整好感度】→ 格式：调整好感度 QQ号 数值（例：调整好感度 123456 100）
【9】 返回主菜单
😎 咲夜：完美的规则配置，可不能出错哦！`;
    
    case "41":
      return `📋 当前好感度规则详情：
加好感阈值：${config.favorConfig.addThreshold}次聊天+1点
超时惩罚：${config.favorConfig.timeout/3600000}小时未聊扣${config.favorConfig.timeoutPenalty}点
词库惩罚：触发词库扣${config.favorConfig.quotaReduce}点
好感度范围：${config.favorConfig.min} - ${config.favorConfig.max}
等级阶梯：陌生→熟悉→友好→亲密`;

    case "0":
      return "👋 溜了溜了！下次想聊记得喊我！";
    
    default:
      return getErrorTips("noCmd", config.currentPersona);
  }
}

// ========== 插件入口 ==========
export default async function (e) {
  await initConfig();
  await initLogDir();
  await initCommonQuotaLib();

  let reply = await getReply(e);
  const userId = e.user_id.toString();
  const msg = e.raw_message.trim();

  if (reply) {
    // 群聊场景：普通用户查好感直接回复，管理员发管理指令提示私聊
    if (e.message_type === "group") {
      await e.reply(reply);
    } else {
      // 私聊场景：管理员指令正常回复
      await e.reply(reply);
    }
  }

  // 主动搭话功能（仅群聊）
  if (e.message_type === "group" && !e.at) {
    const chatMsg = await tryActiveChat(e, config);
    if (chatMsg) await e.reply(chatMsg);
  }

  if (reply && config.guideStep === 0) {
    await writeLog(`用户${userId}：${msg} | 回复：${reply}`);
  }
  return true;
}
