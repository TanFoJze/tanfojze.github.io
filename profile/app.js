
    document.addEventListener('DOMContentLoaded', () => {

      let flagLocked = false;
      let waveStartTimer = null;
      let leaving = false;
      let stopWeatherForLeave = null;
      let pauseBgmForLeave = null;
      let flagTapCount = 0;
      let flagTapTimer = null;
      let profileData = null;   /* profile.json 的原始数据，供顶层的分享等逻辑使用 */
      let tabLinks = {};

      /* 只有国旗模式才拦滚轮；平时不挂非 passive 的 wheel 监听，避免拖慢滚动 */
      const wheelLock = (e) => { if (e.cancelable) e.preventDefault(); };
      const setWheelLock = (on) => {
        if (on) document.addEventListener('wheel', wheelLock, { passive: false });
        else document.removeEventListener('wheel', wheelLock);
      };

      const canvasMain = document.getElementById('weather');
      const canvasBg = document.getElementById('weather-bg');
      const ctxMain = canvasMain ? canvasMain.getContext('2d') : null;
      const ctxBg = canvasBg ? canvasBg.getContext('2d') : null;

      /* ---------- 视图缩放与基础工具 ---------- */
      const FIT_BASE = 411;
      const applyFit = () => {
        const w = window.innerWidth || FIT_BASE;
        const z = Math.max(0.7, Math.min(1.6, w / FIT_BASE));
        document.documentElement.style.setProperty('--fit', z.toFixed(4));
      };
      applyFit();
      /* resize / orientationchange 统一交给 applyOrientationGuard 处理，它内部会按需调用 applyFit */

      const safePath = (d) => (typeof d === 'string' && /^[MmZzLlHhVvCcSsQqTtAa0-9.,\s+-]+$/.test(d)) ? d : '';

      const safeUrl = (u) => (typeof u === 'string' && /^(https?:\/\/|mailto:)/i.test(u.trim())) ? u.trim() : '';

      const safeCssUrl = (u) => {
        if (typeof u !== 'string') return '';
        const v = u.trim();
        if (!/^(https?:\/\/|\.\/)/i.test(v)) return '';
        return v.replace(/['"()\\]/g, '');
      };

      /* 从 profile.json 取值：缺失/空串时用默认值 */
      const pickText = (key, fallback) => {
        const v = profileData ? profileData[key] : undefined;
        return (typeof v === 'string' && v.trim()) ? v : fallback;
      };
      const pickNum = (key, fallback) => {
        const v = profileData ? profileData[key] : undefined;
        return (typeof v === 'number' && isFinite(v)) ? v : fallback;
      };
      const pickBool = (key, fallback) => {
        const v = profileData ? profileData[key] : undefined;
        return (typeof v === 'boolean') ? v : fallback;
      };

      /* 本地记忆：所有选项都记在 localStorage（file:// 等环境自动降级为不记忆） */
      const store = {
        get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
        set(key, val) { try { localStorage.setItem(key, val); } catch (e) {} }
      };

      /* rAF 节流：一帧内多次触发只跑一次 */
      const rafThrottle = (fn) => {
        let pending = false;
        return () => {
          if (pending) return;
          pending = true;
          requestAnimationFrame(() => { pending = false; fn(); });
        };
      };

      /* 带超时的 JSON 拉取；同时支持 JSONC（行注释与块注释都能写进 profile.json） */
      const stripJsonComments = (text) => {
        let out = '';
        let inStr = false;
        for (let i = 0; i < text.length; i++) {
          const c = text[i];
          if (inStr) {
            out += c;
            if (c === '\\') { out += text[i + 1] || ''; i++; }
            else if (c === '"') inStr = false;
            continue;
          }
          if (c === '"') { inStr = true; out += c; continue; }
          if (c === '/' && text[i + 1] === '/') {
            while (i < text.length && text[i] !== '\n') i++;
            i--;
            continue;
          }
          if (c === '/' && text[i + 1] === '*') {
            i += 2;
            while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
            i++;
            continue;
          }
          out += c;
        }
        return out;
      };

      const fetchJson = (url, ms) => {
        const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = ctl ? setTimeout(() => ctl.abort(), ms || 8000) : 0;
        return fetch(url, { signal: ctl ? ctl.signal : undefined })
          .then((r) => (r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))))
          .then((txt) => JSON.parse(stripJsonComments(txt)))
          .finally(() => { if (timer) clearTimeout(timer); });
      };

      /* profile.json 容错：字段类型不对也能渲染而不是整页崩掉 */
      const sanitizeProfile = (d) => {
        const out = (d && typeof d === 'object') ? d : {};
        if (!Array.isArray(out.socials)) out.socials = [];
        if (!out.tabLinks || typeof out.tabLinks !== 'object') out.tabLinks = {};
        return out;
      };

      const SVG_NS = 'http://www.w3.org/2000/svg';
      const SVG_SHAPE_TAGS = { rect: 1, polygon: 1, path: 1, circle: 1, ellipse: 1, g: 1, line: 1 };

      const syncCanvasSize = (c, ctx) => {
        if (!c || !ctx) return;
        const rect = c.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.round(rect.width * dpr));
        const h = Math.max(1, Math.round(rect.height * dpr));
        if (Math.abs(c.width - w) > 2 || Math.abs(c.height - h) > 2) {
          c.width = w;
          c.height = h;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
      };

      let SVG_DATA = {};

      const applySvg = () => {
        document.querySelectorAll('svg[data-svg]').forEach((el) => {
          const group = el.dataset.group || 'ui';
          const d = safePath(SVG_DATA[group] && SVG_DATA[group][el.dataset.svg]);
          if (d) el.innerHTML = '<path fill-rule="evenodd" d="' + d + '"/>';
        });
        const flag = document.querySelector('.avatar-flag svg');
        if (flag && SVG_DATA.flag && Array.isArray(SVG_DATA.flag.shapes)) {
          flag.innerHTML = '';
          SVG_DATA.flag.shapes.forEach((shape) => {
            if (!shape || !SVG_SHAPE_TAGS[shape.tag]) return;
            const node = document.createElementNS(SVG_NS, shape.tag);
            Object.keys(shape.attrs || {}).forEach((k) => {
              if (/^[a-zA-Z-]+$/.test(k)) node.setAttribute(k, String(shape.attrs[k]));
            });
            flag.appendChild(node);
          });
        }
      };

      const THEME_VARS = {
        bg: '--color-bg',
        text: '--color-text',
        textMuted: '--color-text-muted',
        border: '--color-border',
        accent: '--color-accent',
        skeleton: '--color-skeleton',
        bannerBg: '--color-banner-bg',
        imagePlaceholder: '--color-image-placeholder',
        avatarPlaceholder: '--color-avatar-placeholder',
        hoverTint: '--color-hover-tint',
        iconShadow: '--color-icon-shadow',
        socialIcon: '--color-social-icon',
        flagRed: '--color-flag-red',
        flagYellow: '--color-flag-yellow'
      };

      const applyTheme = (theme) => {
        if (!theme) return;
        const root = document.documentElement;
        Object.keys(THEME_VARS).forEach((key) => {
          const value = theme[key];
          if (typeof value === 'string' && value.trim()) {
            root.style.setProperty(THEME_VARS[key], value.trim());
          }
        });
      };

      /* ---------- 标签页 ---------- */
      const tabItems = document.querySelectorAll('.tab-item');

      /* tab 地址：填完整网址直接用；填英文名（intro / ./intro/）就自动拼到 tab_base_url 后面 */
      const resolveTabUrl = (raw) => {
        const v = String(raw || '').trim();
        const direct = safeUrl(v);
        if (direct) return direct;
        const name = v.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
        if (!name) return '';
        const base = String((profileData && profileData.tab_base_url) || '').trim();
        if (!base) return '';
        return safeUrl(base).replace(/\/+$/, '') + '/' + name + '/';
      };

      const showTabPanel = (key, links) => {
        const frame = document.getElementById('feed-frame');
        const empty = document.getElementById('feed-empty');
        if (!frame || !empty) return;
        const raw = links && typeof links[key] === 'string' ? links[key].trim() : '';
        const url = resolveTabUrl(raw);

        if (url) {
          if (frame.getAttribute('src') !== url) frame.src = url;
          frame.style.display = 'block';
          empty.style.display = 'none';
        } else {
          frame.removeAttribute('src');
          frame.style.display = 'none';
          empty.textContent = '这一栏还没有配置网址';
          empty.style.display = 'block';
        }
      };

      const feedToggle = document.getElementById('feed-toggle');
      if (feedToggle) {
        feedToggle.addEventListener('click', () => {
          const collapsed = document.documentElement.classList.toggle('feed-collapsed');
          store.set('bgm-feed-collapsed', collapsed ? '1' : '0');
        });
      }

      tabItems.forEach((tab) => {
        tab.addEventListener('click', () => {
          if (tab.classList.contains('active')) {
            /* 再点当前标签：和折叠按钮同款效果 */
            const collapsed = document.documentElement.classList.toggle('feed-collapsed');
            store.set('bgm-feed-collapsed', collapsed ? '1' : '0');
            return;
          }
          /* 切标签：自动展开内容区 */
          document.documentElement.classList.remove('feed-collapsed');
          store.set('bgm-feed-collapsed', '0');
          tabItems.forEach((t) => t.classList.remove('active'));
          tab.classList.add('active');
          showTabPanel(tab.dataset.tab, tabLinks);
        });
      });

      /* ---------- 社交链接 ---------- */
      const socialBox = document.getElementById('social-links');
      const socialToggle = document.getElementById('social-toggle');

      socialToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = socialBox.classList.toggle('expanded');
        socialToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        socialToggle.setAttribute('aria-label', open ? '收起更多' : '展开更多');
        store.set('bgm-socials', open ? '1' : '0');
      });

      const renderSocials = (list) => {
        const topRow = document.getElementById('social-row-top');
        const bottomRow = document.getElementById('social-row-bottom');
        const toggle = document.getElementById('social-toggle');

        topRow.querySelectorAll('.social-icon').forEach((el) => el.remove());
        bottomRow.innerHTML = '';
        socialBox.classList.remove('expanded');
        toggle.setAttribute('aria-expanded', 'false');

        if (!Array.isArray(list) || !list.length) {
          toggle.style.display = 'none';
          return;
        }

        const make = (item) => {
          const a = document.createElement('a');
          a.className = 'social-icon';
          a.dataset.key = item.key || '';
          const label = item.name || item.key || '';
          if (label) {
            a.title = label;
            a.setAttribute('aria-label', label);
          }
          const d = safePath(SVG_DATA.social && SVG_DATA.social[item.key]);
          if (d) {
            a.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + d + '"/></svg>';
          }
          if (item.copy) {

            a.setAttribute('role', 'button');
            a.addEventListener('click', (e) => {
              e.preventDefault();
              copyText(item.copy)
                .then(() => showToast(item.copy))
                .catch(() => showToast('复制失败'));
            });
          } else {
            const u = safeUrl(item.url);
            if (u) {
              a.href = u;
              a.rel = 'noopener noreferrer';
              if (/^https?:/i.test(u)) a.target = '_blank';
            }
          }
          return a;
        };

        list.forEach((item) => {
          if (!item) return;
          const el = make(item);
          if ((item.row || 1) === 1) {
            topRow.insertBefore(el, toggle);
          } else {
            bottomRow.appendChild(el);
          }
        });

        toggle.style.display = bottomRow.children.length ? 'flex' : 'none';
      };

      /* ---------- 分享与复制 ---------- */
      const shareBtn = document.getElementById('share-btn');
      let shareUrl = location.href;

      const copyText = (text) => {

        if (navigator.clipboard && window.isSecureContext) {
          return navigator.clipboard.writeText(text);
        }
        return new Promise((resolve, reject) => {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.top = '-1000px';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          ta.setSelectionRange(0, ta.value.length);
          let ok = false;
          try {
            ok = document.execCommand('copy');
          } catch (err) {
            ok = false;
          }
          document.body.removeChild(ta);
          if (ok) resolve(); else reject(new Error('copy failed'));
        });
      };

      let toastTimer = null;
      const showToast = (text, ms, nowrap, slow) => {
        const el = document.getElementById('toast');
        if (!el) return;
        el.textContent = text;
        el.classList.toggle('nowrap', !!nowrap);
        el.classList.toggle('slow', !!slow);
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show', 'slow'), ms || 1800);
      };

      let shareTimer = null;
      const flashShare = (label, ok) => {
        shareBtn.textContent = label;
        shareBtn.classList.toggle('copied', ok);
        clearTimeout(shareTimer);
        shareTimer = setTimeout(() => {
          shareBtn.textContent = '分享';
          shareBtn.classList.remove('copied');
        }, 1600);
      };

      const shareTarget = () => (document.documentElement.classList.contains('flag-mode')
        ? 'https://www.gov.cn'
        : shareUrl);

      const sharePayload = () => {
        const govLink = document.documentElement.classList.contains('flag-mode');
        const d = profileData || {};
        return {
          title: govLink ? '中国政府网' : document.title,
          text: govLink ? '中华人民共和国' : String(d.display_name || '') + ' ' + String(d.handle || ''),
          url: shareTarget()
        };
      };

      const fallbackCopy = () => {
        copyText(shareTarget())
          .then(() => flashShare('已复制', true))
          .catch(() => flashShare('复制失败', false));
      };

      shareBtn.addEventListener('click', () => {
        /* 弹底部弹层 + 自动复制链接 + 系统分享（有就调） */
        const moreOverlay = document.getElementById('more-sheet-overlay');
        if (moreOverlay) {
          const t = document.getElementById('more-sheet-title');
          if (t) t.textContent = '分享';
          const b = document.getElementById('more-sheet-body');
          if (b) b.textContent = shareTarget();
          moreOverlay.hidden = false;
        }
        copyText(shareTarget())
          .then(() => flashShare('已复制', true))
          .catch(() => flashShare('复制失败', false));
        if (navigator.share) {
          navigator.share(sharePayload()).catch((err) => { if (err && err.name === 'AbortError') return; });
        }
      });

      /* ---------- 全屏与屏幕方向 ---------- */
      const fsBtn = document.getElementById('fullscreen-btn');

      const isFullscreen = () => !!(
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.msFullscreenElement
      );

      const lockPortrait = () => {
        try {
          const o = window.screen && screen.orientation;
          if (!o || typeof o.lock !== 'function') return;
          const p = o.lock('portrait');
          if (p && typeof p.then === 'function') {
            p.catch(() => {});
          }
        } catch (e) {  }
      };

      const unlockOrientation = () => {
        try {
          if (screen.orientation && screen.orientation.unlock) {
            screen.orientation.unlock();
          }
        } catch (e) {}
      };

      /* 只在手机这类触屏设备上强制竖屏；桌面保持 411px 竖屏列居中，不旋转 */
      const isTouchDevice = () => {
        const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        return (navigator.maxTouchPoints > 0 || coarse) && !(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
      };

      const applyOrientationGuard = () => {
        const root = document.documentElement;
        const landscape = window.innerWidth > window.innerHeight;
        if (landscape && isTouchDevice()) {
          root.classList.add('force-portrait');
          /* 旋转之后可视宽度变成视口高度，缩放基准要跟着换，否则内容会被裁掉 */
          const z = Math.max(0.7, Math.min(1.6, (window.innerHeight || 411) / 411));
          root.style.setProperty('--fit', z.toFixed(4));
          lockPortrait();
        } else {
          root.classList.remove('force-portrait');
          if (typeof applyFit === 'function') applyFit();
        }
      };

      applyOrientationGuard();

      const guardTick = rafThrottle(applyOrientationGuard);
      window.addEventListener('resize', guardTick);
      window.addEventListener('orientationchange', () => {
        setTimeout(guardTick, 60);
        setTimeout(guardTick, 150);
        setTimeout(guardTick, 500);
      });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) applyOrientationGuard();
      });
      if (window.matchMedia) {
        const mq = window.matchMedia('(orientation: landscape)');
        if (mq.addEventListener) mq.addEventListener('change', applyOrientationGuard);
        else if (mq.addListener) mq.addListener(applyOrientationGuard);
      }

      const scheduleGuard = () => {
        applyOrientationGuard();
        setTimeout(applyOrientationGuard, 250);
        setTimeout(applyOrientationGuard, 700);
      };

      fsBtn.addEventListener('click', () => {
        if (!isFullscreen()) {

          const el = document.documentElement;
          const request = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
          if (request) {
            const p = request.call(el);
            if (p && typeof p.catch === 'function') p.catch(() => {});
          }
          lockPortrait();
        } else {

          const exit = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
          if (exit) {
            const p = exit.call(document);
            if (p && typeof p.catch === 'function') p.catch(() => {});
          }
          unlockOrientation();
        }
      });

      const fsIcon = (key) => {
        const d = safePath(SVG_DATA.ui && SVG_DATA.ui[key]);
        return d ? '<svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="' + d + '"/></svg>' : '';
      };
      const updateFsButton = () => {
        const full = isFullscreen();
        fsBtn.innerHTML = full ? fsIcon('fullscreenExit') : fsIcon('fullscreenEnter');
        if (full) {
          lockPortrait();
        } else {
          unlockOrientation();
        }
        scheduleGuard();
      };

      document.addEventListener('fullscreenchange', updateFsButton);
      document.addEventListener('webkitfullscreenchange', updateFsButton);
      document.addEventListener('MSFullscreenChange', updateFsButton);

      /* ---------- 用户默认设置（Cookie 弹窗）：这些键都可以设用户默认 ----------
         空 = 用 profile.json（主默认文件）里的值 */
      const USER_DEFAULT_FIELDS = [
        { k: 'page_title', label: '页面标题', type: 'text' },
        { k: 'display_name', label: '显示名', type: 'text' },
        { k: 'real_name', label: '原名', type: 'text' },
        { k: 'handle', label: '账号(@)', type: 'text' },
        { k: 'bio', label: '简介', type: 'text' },
        { k: 'bio_more', label: '详细简介', type: 'text' },
        { k: 'bio_limit', label: '简介截断字数', type: 'number' },
        { k: 'pull_jump_url', label: '下拉跳转网址', type: 'text' },
        { k: 'pull_hint_pull', label: '下拉提示语', type: 'text' },
        { k: 'pull_hint_ready', label: '松手提示语', type: 'text' },
        { k: 'name_tooltip', label: '名字提示', type: 'text' },
        { k: 'bird_tooltip', label: '蓝鸟提示', type: 'text' },
        { k: 'remark_name', label: '备注名', type: 'text' },
        { k: 'panel_row1_text', label: '板块1标题', type: 'text' },
        { k: 'panel_row1_body', label: '板块1正文', type: 'text' },
        { k: 'panel_row2_text', label: '板块2标题', type: 'text' },
        { k: 'panel_row2_body', label: '板块2正文', type: 'text' },
        { k: 'panel_image_url', label: '板块1图片', type: 'text' },
        { k: 'panel_image_fallback', label: '板块1图兜底', type: 'text' },
        { k: 'panel_row2_image_url', label: '板块2图片', type: 'text' },
        { k: 'panel_row2_image_fallback', label: '板块2图兜底', type: 'text' },
        { k: 'background_image_url', label: '背景图', type: 'text' },
        { k: 'background_fallback_url', label: '背景图兜底', type: 'text' },
        { k: 'avatar_image_url', label: '头像图', type: 'text' },
        { k: 'avatar_fallback_url', label: '头像图兜底', type: 'text' },
        { k: 'bgm_url', label: '音乐地址', type: 'text' },
        { k: 'bgm_volume', label: '音乐音量', type: 'number' },
        { k: 'emoji_rain_count', label: 'Emoji数量', type: 'number' },
        { k: 'theme_default', label: '默认主题', type: 'text' },
        { k: 'weather_default', label: '默认天气', type: 'text' },
        { k: 'glass_default', label: '默认玻璃(1/0)', type: 'text' },
        { k: 'flag_name', label: '国旗模式名字', type: 'text' },
        { k: 'flag_handle', label: '国旗模式账号', type: 'text' },
        { k: 'flag_birth', label: '国旗模式出生', type: 'text' },
        { k: 'flag_link', label: '国旗模式链接', type: 'text' },
        { k: 'flag_link_text', label: '国旗模式链接文字', type: 'text' },
        { k: 'flag_toast', label: '国旗模式提示', type: 'text' },
        { k: 'flag_intro', label: '国旗模式介绍', type: 'text' },
        { k: 'typewriter_ms_per_char', label: '打字速度ms/字', type: 'number' },
        { k: 'caret_blink_ms', label: '光标闪烁ms', type: 'number' },
        { k: 'veil_fade_ms', label: '图片遮罩淡出ms', type: 'number' },
        { k: 'boot_fade_ms', label: '入场淡入ms', type: 'number' },
        { k: 'boot_delay_ms', label: '入场延迟ms', type: 'number' },
        { k: 'toast_ms', label: 'Toast时长ms', type: 'number' },
        { k: 'pull_springback_ms', label: '下拉回弹ms', type: 'number' },
        { k: 'flag_banner_ms', label: '国旗横幅ms', type: 'number' },
        { k: 'flag_wave_ms', label: '国旗飘动ms', type: 'number' },
        { k: 'entrance_user_name_ms', label: '入场-名字-时长ms', type: 'number' },
        { k: 'entrance_user_name_delay', label: '入场-名字-延迟ms', type: 'number' },
        { k: 'entrance_user_handle_ms', label: '入场-账号-时长ms', type: 'number' },
        { k: 'entrance_user_handle_delay', label: '入场-账号-延迟ms', type: 'number' },
        { k: 'entrance_user_bio_ms', label: '入场-简介-时长ms', type: 'number' },
        { k: 'entrance_user_bio_delay', label: '入场-简介-延迟ms', type: 'number' },
        { k: 'entrance_user_meta_ms', label: '入场-资料-时长ms', type: 'number' },
        { k: 'entrance_user_meta_delay', label: '入场-资料-延迟ms', type: 'number' },
        { k: 'entrance_action_buttons_ms', label: '入场-按钮-时长ms', type: 'number' },
        { k: 'entrance_action_buttons_delay', label: '入场-按钮-延迟ms', type: 'number' },
        { k: 'entrance_tabs_ms', label: '入场-Tab栏-时长ms', type: 'number' },
        { k: 'entrance_tabs_delay', label: '入场-Tab栏-延迟ms', type: 'number' },
        { k: 'birth_info', label: '出生日期', type: 'text' },
        { k: 'join_date', label: '更新日期', type: 'text' },
        { k: 'link_url', label: '链接地址', type: 'text' },
        { k: 'link_text', label: '链接文字', type: 'text' },
        { k: 'share_url', label: '分享网址', type: 'text' },
        { k: 'tab_base_url', label: '标签页基础网址', type: 'text' },
        { k: 'background_low_url', label: '背景图低清占位', type: 'text' },
        { k: 'avatar_low_url', label: '头像低清占位', type: 'text' },
        /* 运行时状态（存在 localStorage 的当前设置），也可以设用户默认 */
        { k: 'bgm-theme', label: '主题模式(夜晚/白天/custom)', type: 'text', runtime: true },
        { k: 'bgm-color-bg', label: '界面颜色(#hex)', type: 'text', runtime: true },
        { k: 'bgm-color-text', label: '字体颜色(#hex)', type: 'text', runtime: true },
        { k: 'bgm-color-accent', label: '强调色(#hex)', type: 'text', runtime: true },
        { k: 'bgm-music-url', label: '自定义音乐网址', type: 'text', runtime: true },
        { k: 'music_state', label: '音乐状态(playing/paused)', type: 'text', runtime: true },
        { k: 'weather_state', label: '当前天气模式', type: 'text', runtime: true },
        { k: 'weather_kind', label: '下什么(无/雨/雪/Emoji)', type: 'text', runtime: true },
        { k: 'weather_place', label: '在哪下(全屏/背景图)', type: 'text', runtime: true },
        { k: 'bgm-bio', label: '简介是否展开(1/0)', type: 'text', runtime: true },
        { k: 'bgm-socials', label: '社交媒体是否展开(1/0)', type: 'text', runtime: true },
        { k: 'bgm-glass', label: '是否开启玻璃效果(1/0)', type: 'text', runtime: true },
        { k: 'bgm-statusbar', label: '状态栏(1/0)', type: 'text', runtime: true },
        { k: 'bgm-lightning', label: '闪电(1/0)', type: 'text', runtime: true },
        { k: 'bgm-rainlens', label: '雨滴镜头(1/0)', type: 'text', runtime: true },
        { k: 'bgm-feed-collapsed', label: '调用窗口(1折叠/0展开)', type: 'text', runtime: true },
        { k: 'gallery_count', label: '图库数量(1-8)', type: 'text', placeholder: '4' },
        { k: 'gallery_img_1', label: '图库图片1(空=默认)', type: 'text' },
        { k: 'gallery_img_2', label: '图库图片2(空=默认)', type: 'text' },
        { k: 'gallery_img_3', label: '图库图片3(空=默认)', type: 'text' },
        { k: 'gallery_img_4', label: '图库图片4(空=默认)', type: 'text' },
        { k: 'gallery_img_5', label: '图库图片5(空=默认)', type: 'text' },
        { k: 'gallery_img_6', label: '图库图片6(空=默认)', type: 'text' },
        { k: 'gallery_img_7', label: '图库图片7(空=默认)', type: 'text' },
        { k: 'gallery_img_8', label: '图库图片8(空=默认)', type: 'text' },
        { k: 'tool_order', label: '工具顺序', type: 'text', internal: true },
        { k: 'tool_hidden', label: '工具隐藏', type: 'text', internal: true }
      ];

      const RUNTIME_DEFAULT_KEYS = ['bgm-theme', 'bgm-color-bg', 'bgm-color-text', 'bgm-color-accent', 'bgm-music-url', 'music_state', 'weather_state', 'bgm-bio', 'bgm-socials', 'bgm-glass', 'bgm-statusbar', 'bgm-lightning', 'bgm-rainlens', 'bgm-feed-collapsed'];

      /* 锁定：默认锁上后，主界面操作都按锁定前的设置走 */
      const defaultsLocked = () => {
        try { return localStorage.getItem('bgm-defaults-lock') === '1'; } catch (e) { return false; }
      };
      const lockedVal = (k) => {
        if (!defaultsLocked()) return null;
        const ud = readUserDefaults();
        const v = ud[k];
        return (typeof v === 'string' && v.trim()) ? v.trim() : null;
      };

      const readUserDefaults = () => {
        try { return JSON.parse(localStorage.getItem('bgm-user-defaults') || '{}') || {}; } catch (e) { return {}; }
      };

      /* 运行时状态的用户默认：没锁时只在本地没存过时写入；锁上后强制按锁定值恢复 */
      const applyRuntimeDefaults = () => {
        const ud = readUserDefaults();
        RUNTIME_DEFAULT_KEYS.forEach((k) => {
          const v = ud[k];
          if (typeof v !== 'string') return;
          const t = String(v).trim();
          if (!t) return;
          if (defaultsLocked()) { store.set(k, t); return; }
          if (store.get(k) === null) store.set(k, t);
        });
        /* 下什么 + 在哪下 → 拼成天气模式（weather_state 没设过时） */
        if (store.get('weather_state') === null) {
          const kind = String(ud.weather_kind || '').trim();
          const place = String(ud.weather_place || '').trim();
          if (kind || place) {
            let mode = 'none';
            const k = kind || 'rain';
            const isBg = place === '背景图' || place === 'bg';
            if (k === 'none' || k === '无') mode = 'none';
            else if (k === 'rain' || k === '雨') mode = isBg ? 'bgRain' : 'rain';
            else if (k === 'snow' || k === '雪') mode = isBg ? 'bgSnow' : 'snow';
            else if (k === 'emoji' || k === 'Emoji') mode = isBg ? 'emoji' : 'emojiFull';
            store.set('weather_state', mode);
          }
        }
      };

      const applyUserDefaults = (d) => {
        const ud = readUserDefaults();
        const ANIM_KEYS = ['typewriter_ms_per_char', 'caret_blink_ms', 'veil_fade_ms', 'boot_fade_ms', 'boot_delay_ms',
          'toast_ms', 'pull_springback_ms', 'flag_banner_ms', 'flag_wave_ms'];
        const ENTR = ['user_name', 'user_handle', 'user_bio', 'user_meta', 'action_buttons', 'tabs'];
        USER_DEFAULT_FIELDS.forEach((f) => {
          const v = ud[f.k];
          if (typeof v !== 'string') return;
          const t = String(v).trim();
          if (!t) return;   /* 空 = 用 profile.json 主默认 */
          /* 社交媒体：social_name_<key> / social_url_<key> → 改 data.socials 对应项 */
          const sm = f.k.match(/^social_(name|url)_(.+)$/);
          if (sm) {
            d.socials = Array.isArray(d.socials) ? d.socials : [];
            let item = d.socials.find((x) => x && x.key === sm[2]);
            if (!item) {
              item = { key: sm[2], name: '', url: '' };
              d.socials.push(item);
            }
            if (sm[1] === 'name') item.name = t;
            else item.url = t;
            return;
          }
          /* 动画速度都写进 data.animations（含入场分组） */
          if (f.type === 'number' && (ANIM_KEYS.indexOf(f.k) >= 0 || f.k.indexOf('entrance_') === 0)) {
            const n = Number(t);
            if (!Number.isFinite(n)) return;
            d.animations = d.animations || {};
            if (ANIM_KEYS.indexOf(f.k) >= 0) {
              d.animations[f.k] = n;
            } else {
              const m = f.k.match(/^entrance_([a-z_]+)_(ms|delay)$/);
              if (m && ENTR.indexOf(m[1]) >= 0) {
                d.animations.entrance = d.animations.entrance || {};
                d.animations.entrance[m[1]] = d.animations.entrance[m[1]] || {};
                d.animations.entrance[m[1]][m[2] === 'ms' ? 'duration_ms' : 'delay_ms'] = n;
              }
            }
            return;
          }
          if (f.type === 'number') {
            const n = Number(t);
            if (Number.isFinite(n)) d[f.k] = n;
          } else {
            d[f.k] = t;
          }
        });
        /* 社交媒体字段是动态键（social_name_<key>/social_url_<key>），单独扫一遍 */
        Object.keys(ud).forEach((k) => {
          if (k.indexOf('social_name_') !== 0 && k.indexOf('social_url_') !== 0) return;
          const v = ud[k];
          if (typeof v !== 'string' || !v.trim()) return;
          const sm = k.match(/^social_(name|url)_(.+)$/);
          if (!sm) return;
          d.socials = Array.isArray(d.socials) ? d.socials : [];
          let item = d.socials.find((x) => x && x.key === sm[2]);
          if (!item) {
            item = { key: sm[2], name: '', url: '' };
            d.socials.push(item);
          }
          if (sm[1] === 'name') item.name = v.trim();
          else item.url = v.trim();
        });
      };

      /* ---------- 数据加载（profile.json + profilesvg.json）---------- */
      const svgPromise = fetchJson('./profilesvg.json', 8000).catch(() => ({}));

      const dataPromise = fetchJson('./profile.json', 8000)
        .catch(() => fetchJson('./profile.json', 12000));

      Promise.all([dataPromise, svgPromise])
        .then(([rawData, svg]) => {
          const data = sanitizeProfile(rawData);
          applyUserDefaults(data);
          applyRuntimeDefaults();
          profileData = data;

          /* ---------- 动画速度配置：全部从 profile.json 的 animations 读取 ---------- */
          (() => {
            const root = document.documentElement;
            const cfg = (data.animations && typeof data.animations === 'object') ? data.animations : {};
            const num = (v, d) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : d);
            const sec = (v, d) => (num(v, d) / 1000).toFixed(3) + 's';

            root.style.setProperty('--veil-ms', sec(cfg.veil_fade_ms, 450));
            root.style.setProperty('--caret-ms', sec(cfg.caret_blink_ms, 530));
            root.style.setProperty('--boot-ms', sec(cfg.boot_fade_ms, 420));
            root.style.setProperty('--boot-delay', sec(cfg.boot_delay_ms, 100));
            root.style.setProperty('--toast-ms', sec(cfg.toast_ms, 200));
            root.style.setProperty('--flag-wave-ms', sec(cfg.flag_wave_ms, 420));
            root.style.setProperty('--pull-ms', sec(cfg.pull_springback_ms, 300));
            root.style.setProperty('--flag-ms', sec(cfg.flag_banner_ms, 450));

            const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            const ent = (cfg.entrance && typeof cfg.entrance === 'object') ? cfg.entrance : {};
            const seq = [
              ['.user-name', 'user_name'], ['.user-handle', 'user_handle'], ['.user-bio', 'user_bio'],
              ['.user-meta', 'user_meta'], ['.action-buttons', 'action_buttons'], ['.tabs', 'tabs']
            ];
            seq.forEach(([sel, key]) => {
              const el = document.querySelector(sel);
              if (!el) return;
              const item = (ent[key] && typeof ent[key] === 'object') ? ent[key] : {};
              el.style.animation = 'none';
              void el.offsetWidth;
              if (!reduced) {
                el.style.animation = 'entFadeUp ' + num(item.duration_ms, 550) + 'ms cubic-bezier(0.22, 0.61, 0.36, 1) ' + num(item.delay_ms, 0) + 'ms backwards';
              }
            });
            root.classList.remove('anim-pending');
          })();

          /* 三色自定义（都在工具设置弹窗里设，浏览器记住）：
             bg     = 界面背景主色（不含文字/链接颜色）
             text   = 所有字体颜色（不含链接和强调文字）
             accent = 强调色，单独设置（链接、强调按钮等用这个色） */
          let customBg = store.get('bgm-color-bg') || '';
          let customText = store.get('bgm-color-text') || '';
          let customAccent = store.get('bgm-color-accent') || '';

          const applyCustomOverrides = () => {
            const root = document.documentElement;
            if (customBg) {
              root.style.setProperty('--color-bg', customBg);
              root.style.setProperty('--color-banner-bg', customBg);
              root.style.setProperty('--color-border', 'rgba(255,255,255,0.18)');
              root.style.setProperty('--color-skeleton', 'color-mix(in srgb, ' + customBg + ' 72%, black)');
            }
            if (customText) {
              root.style.setProperty('--color-text', customText);
              root.style.setProperty('--color-text-muted', 'color-mix(in srgb, ' + customText + ' 65%, transparent)');
            }
            if (customAccent) {
              root.style.setProperty('--color-accent', customAccent);
            }
          };

          const savedTheme = store.get('bgm-theme');
          let themeMode = 'night';
          if (savedTheme !== null) {
            themeMode = (savedTheme === 'day' || savedTheme === 'custom') ? savedTheme : 'night';
          } else {
            themeMode = (data.theme_default || 'night') === 'day' ? 'day' : 'night';
          }
          /* 主题切换渐变：给 html 挂一个短暂的 theme-anim 类，颜色平滑过渡 */
          let themeAnimTimer = 0;
          const pulseThemeAnim = () => {
            const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            if (reduced) return;
            const root = document.documentElement;
            root.classList.remove('theme-anim');
            void root.offsetWidth;
            root.classList.add('theme-anim');
            if (themeAnimTimer) clearTimeout(themeAnimTimer);
            themeAnimTimer = setTimeout(() => root.classList.remove('theme-anim'), 600);
          };

          const applyThemeForMode = (mode) => {
            const t = mode === 'day' ? (data.themeLight || data.theme) : data.theme;
            applyTheme(t);
            const root = document.documentElement;
            /* 界面颜色只在「主题色」档生效；夜晚/白天保持各自的原始底色 */
            if (mode === 'custom' && customBg) {
              root.style.setProperty('--color-bg', customBg);
              root.style.setProperty('--color-banner-bg', customBg);
              root.style.setProperty('--color-border', 'rgba(255,255,255,0.18)');
              root.style.setProperty('--color-skeleton', 'color-mix(in srgb, ' + customBg + ' 72%, black)');
            }
            /* 字体颜色只在夜晚/主题色这两档深底上生效；
               白天模式保持白底深字，否则自定义的浅色字在白底上看不见 */
            if (customText && mode !== 'day') {
              root.style.setProperty('--color-text', customText);
              root.style.setProperty('--color-text-muted', 'color-mix(in srgb, ' + customText + ' 65%, transparent)');
            }
            /* 强调色是独立设置，三档都生效 */
            if (customAccent) {
              root.style.setProperty('--color-accent', customAccent);
            }
            document.documentElement.classList.toggle('day', mode === 'day');
          };
          applyThemeForMode(themeMode);
          if (data.page_title) document.title = String(data.page_title);

          if (data.share_url) shareUrl = data.share_url;

          /* 原名徽章：「原名」两字固定，后面的名字可在 profile.json 的 real_name 改 */
          const realNameEl = document.getElementById('real-name-badge');
          if (realNameEl) realNameEl.textContent = '原名' + (typeof data.real_name === 'string' && data.real_name.trim() ? data.real_name : 'XSX');



          /* 名字 / 蓝鸟的 tooltip 文案（profile.json 可改） */
          const nameElTip = document.getElementById('display-name');
          if (nameElTip) nameElTip.setAttribute('data-tip', pickText('name_tooltip', '我没有自己编写的能力,只能借人工智能创作,像艾青那样,给世界留下一点什么。'));
          const birdElTip = document.querySelector('.name-bird');
          if (birdElTip) birdElTip.setAttribute('data-tip', pickText('bird_tooltip', '向往美好'));

          /* 备注名（用户默认，Cookie 里可改）：显示在蓝鸟右边，没有就不显示 */
          const remarkBadge = document.getElementById('remark-badge');
          const remarkText = typeof data.remark_name === 'string' ? data.remark_name.trim() : '';
          if (remarkBadge) {
            remarkBadge.textContent = remarkText;
            remarkBadge.hidden = !remarkText;
          }

          /* 桌面：悬停名字 → 下划线 + 跟随鼠标的浮动 tooltip（左上角在鼠标右下），离开后淡出 */
          if (nameElTip) {
            const fine = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
            if (fine) {
              const floatTip = document.getElementById('name-float-tip');
              let tipOn = false;
              const moveTip = (x, y) => {
                if (!floatTip) return;
                const fit = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fit')) || 1;
                floatTip.style.left = ((x + 12) / fit) + 'px';
                floatTip.style.top = ((y + 14) / fit) + 'px';
              };
              nameElTip.addEventListener('mouseenter', (e) => {
                tipOn = true;
                nameElTip.classList.add('hover-tip');
                if (floatTip) {
                  floatTip.textContent = nameElTip.getAttribute('data-tip') || '';
                  floatTip.hidden = false;
                  floatTip.classList.add('show');
                  moveTip(e.clientX, e.clientY);
                }
              });
              document.addEventListener('mousemove', (e) => {
                if (tipOn) moveTip(e.clientX, e.clientY);
              });
              nameElTip.addEventListener('mouseleave', () => {
                tipOn = false;
                nameElTip.classList.remove('hover-tip');
                if (floatTip) floatTip.classList.remove('show');
              });
              if (floatTip) {
                floatTip.addEventListener('transitionend', () => {
                  if (!floatTip.classList.contains('show')) floatTip.hidden = true;
                });
              }
            }
            /* 手机：点一下 → toast 位置显示 3.5 秒，0.5 秒渐变消失（国旗模式显示中国介绍） */
            nameElTip.addEventListener('click', (e) => {
              e.stopPropagation();
              showToast(nameElTip.getAttribute('data-tip') || pickText('name_tooltip', '我没有自己编写的能力,只能借人工智能创作,像艾青那样,给世界留下一点什么。'), 3500, false, true);
            });
          }

          tabLinks = data.tabLinks || {};
          const firstTab = document.querySelector('.tab-item.active');
          if (firstTab) showTabPanel(firstTab.dataset.tab, tabLinks);
          /* 默认折叠；只有用户手动展开过（存了 0）才保持展开 */
          if (store.get('bgm-feed-collapsed') !== '0') {
            document.documentElement.classList.add('feed-collapsed');
          }

          /* 调用窗口高度 = 头像顶部 → 分享按钮底部 */
          const syncFeedHeight = () => {
            const av = document.getElementById('profile-avatar');
            const sb = document.getElementById('share-btn');
            if (!av || !sb) return;
            const a = av.getBoundingClientRect();
            const s = sb.getBoundingClientRect();
            const h = Math.max(120, Math.round(s.bottom - a.top));
            document.documentElement.style.setProperty('--feed-h', h + 'px');
          };
          syncFeedHeight();
          window.addEventListener('resize', rafThrottle(syncFeedHeight));

          document.getElementById('display-name').textContent = data.display_name || '';
          document.getElementById('user-handle').textContent = data.handle || '';
          const avatarBox = document.getElementById('profile-avatar');
          const flagBox = document.querySelector('.avatar-flag');
          const shownName = data.display_name || '';

          if (avatarBox) {
            avatarBox.addEventListener('click', () => {
              /* 国旗模式下点头像：弹「中华人民共和国万岁 世界人民大团结万岁」 */
              if (document.documentElement.classList.contains('flag-mode')) {
                showToast(pickText('flag_toast', '中华人民共和国万岁 世界人民大团结万岁'), 3000, true);
                return;
              }
              showToast(shownName + '希望\n安宁与美好，常伴您左右', 3000);
            });
          }

          const flagWave = document.getElementById('flag-wave');
          const flagOverlay = document.getElementById('flag-overlay');
          let waveTimer = null;
          let waveMaskTimer = null;

          if (flagBox) {
            flagBox.addEventListener('click', (e) => {
              e.stopPropagation();
              if (flagLocked) return;

              flagTapCount += 1;
              if (flagTapCount < 2) {
                showToast(pickText('flag_toast', '中华人民共和国万岁 世界人民大团结万岁'), 1600, true);
                clearTimeout(flagTapTimer);
                flagTapTimer = setTimeout(() => { flagTapCount = 0; }, 1600);
                return;
              }
              flagTapCount = 0;
              clearTimeout(flagTapTimer);

              const wasNight = isNight;
              const hadGlass = document.documentElement.classList.contains('glass');
              const wasPlaying = bgmEl ? !bgmEl.paused : false;

              if (data.themeRed) {
                applyTheme(data.themeRed);
                document.documentElement.classList.add('red-theme');
              }
              document.documentElement.classList.remove('glass');
              if (btnGlass) btnGlass.classList.remove('on');

              if (bgmEl && !bgmEl.paused) {
                bgmEl.pause();
                setIcon(btnMusic, 'musicOff');
              }

              bioSwap(CORE_VALUES);

              const nameEl = document.getElementById('display-name');
              const handleEl = document.getElementById('user-handle');
              const birthEl = document.getElementById('meta-birth');
              const linkEl = document.getElementById('meta-link');
              if (nameEl) nameEl.textContent = pickText('flag_name', '中华人民共和国');
              if (nameEl) nameEl.setAttribute('data-tip', pickText('flag_intro', '中华人民共和国（中国）位于亚洲东部、太平洋西岸，陆地面积约960万平方千米，是世界上人口最多的国家之一，也是联合国安理会常任理事国。首都北京，国旗为五星红旗，国庆日为10月1日。'));
              if (handleEl) handleEl.textContent = pickText('flag_handle', '@1949.10.1');
              if (birthEl) birthEl.textContent = pickText('flag_birth', '成立于1949年10月1日');
              document.documentElement.classList.add('flag-mode');
              syncIframeState();
              if (linkEl) {
                linkEl.href = pickText('flag_link', 'https://www.gov.cn');
                linkEl.textContent = pickText('flag_link_text', 'www.gov.cn');
              }
              flagLocked = true;
              setWheelLock(true);
              if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
              particles = [];
              clearAll();
              document.documentElement.classList.remove(
                'weather-rain', 'weather-snow', 'weather-emoji', 'weather-emojiFull', 'weather-bg-rain', 'weather-bg-snow'
              );

              const overlayEl = document.getElementById('flag-overlay');
              if (overlayEl) {
                overlayEl.classList.add('on');
                overlayEl.style.opacity = '1';
                overlayEl.style.transform = 'scale(1)';
              }
              const sectionEl = document.querySelector('.profile-section');
              if (sectionEl) sectionEl.classList.add('flag-open');
              const bannerWrapEl = document.querySelector('.profile-banner-wrap');
              if (bannerWrapEl) {
                /* 国旗按真实 3:2 长宽比等比缩放：高 = 宽 × 2/3（用设计单位宽，避免 zoom 放大误差） */
                const fit = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fit')) || 1;
                const designW = bannerWrapEl.getBoundingClientRect().width / fit;
                const flagH = Math.round(designW * 2 / 3);
                bannerWrapEl.style.transition = 'height var(--flag-ms, 0.45s) cubic-bezier(0.22, 0.61, 0.36, 1)';
                bannerWrapEl.style.height = flagH + 'px';
              }
              clearTimeout(waveMaskTimer);
              waveMaskTimer = setTimeout(() => {
                if (bannerWrapEl && flagWave) {
                  flagWave.style.setProperty('--wave-top', Math.round(bannerWrapEl.getBoundingClientRect().bottom) + 'px');
                }
              }, 480);

              if (flagWave) {
                const r = flagBox.getBoundingClientRect();
                flagWave.style.setProperty('--fx', (r.left + r.width / 2).toFixed(1) + 'px');
                flagWave.style.setProperty('--fy', (r.top + r.height / 2).toFixed(1) + 'px');
                flagWave.style.setProperty('--wave-color', (data.themeRed && data.themeRed.bg) || '#c8102e');
                if (bannerWrapEl) {
                  /* 波峰位置 = 国旗底部（视口像素：宽 × 2/3） */
                  const fh = Math.round(bannerWrapEl.getBoundingClientRect().width * 2 / 3);
                  flagWave.style.setProperty('--wave-top', fh.toFixed(0) + 'px');
                }
                clearTimeout(waveStartTimer);
                waveStartTimer = setTimeout(() => {
                  flagWave.classList.add('on');
                }, 460);
                clearTimeout(waveTimer);
                waveTimer = setTimeout(() => {
                  flagWave.classList.remove('on');
                  flagLocked = false;
                  setWheelLock(false);
                  particles = [];
                  startWeather();

                  pulseThemeAnim();
                  applyThemeForMode(themeMode);
                  setIcon(btnTheme, themeIconFor(themeMode));
                  document.documentElement.classList.remove('red-theme');
                  document.documentElement.classList.remove('flag-mode');
                  if (hadGlass) {
                    document.documentElement.classList.add('glass');
                    if (btnGlass) btnGlass.classList.add('on');
                  }
                  syncIframeState();
                  if (wasPlaying && bgmEl) {
                    const pb = bgmEl.play();
                    if (pb && pb.catch) pb.catch(() => {});
                    setIcon(btnMusic, 'musicOn');
                  }
                  bioSwap(null);
                  const nameEl2 = document.getElementById('display-name');
                  const handleEl2 = document.getElementById('user-handle');
                  const birthEl2 = document.getElementById('meta-birth');
                  const linkEl2 = document.getElementById('meta-link');
                  if (nameEl2) nameEl2.textContent = data.display_name || '';
                  if (nameEl2) nameEl2.setAttribute('data-tip', pickText('name_tooltip', '我没有自己编写的能力,只能借人工智能创作,像艾青那样,给世界留下一点什么。'));
                  if (handleEl2) handleEl2.textContent = data.handle || '';
                  if (birthEl2) birthEl2.textContent = data.birth_info || '';
                  if (linkEl2) {
                    linkEl2.href = data.link_url || '#';
                    linkEl2.textContent = data.link_text || data.link_url || '';
                  }
                  const ov = document.getElementById('flag-overlay');
                  if (ov) {
                    ov.classList.remove('on');
                    ov.style.opacity = '0';
                    ov.style.transform = 'scale(1.05)';
                  }
                  if (sectionEl) sectionEl.classList.remove('flag-open');
                  const w3 = document.querySelector('.profile-banner-wrap');
                  if (w3) w3.style.height = baseHeight + 'px';
                }, 3000);
              }

              showToast(pickText('flag_toast', '中华人民共和国万岁 世界人民大团结万岁'), 3000, true);
            });
          }

          const bioWrap = document.getElementById('user-bio-wrap');
          const bioEl = document.getElementById('profile-bio');
          const bioMore = document.getElementById('profile-bio-more');
          const bioToggle = document.getElementById('bio-toggle');
          const BIO_LIMIT = pickNum('bio_limit', 15);
          const fullBio = String(data.bio || '');
          const moreBio = String(data.bio_more || '');
          const BIO_TRUNC = fullBio.length > BIO_LIMIT;
          const TYPE_MS = (data.animations && typeof data.animations === 'object' && typeof data.animations.typewriter_ms_per_char === 'number') ? data.animations.typewriter_ms_per_char : 42;   /* 每字间隔，可在 profile.json 调 */
          const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

          let bioExpanded = true;   /* 详细简介默认展开 */
          let typePos = 0;      /* fullBio 已打印字数 */
          let ellShown = false; /* 省略号是否已打出 */
          let morePos = 0;      /* moreBio 已打印字数 */
          let typeTimer = 0;

          /* 当前应显示的短文本（收起态：打满 BIO_LIMIT 停住，再打出省略号） */
          const bioText = () => {
            if (bioExpanded) return fullBio.slice(0, typePos);
            if (BIO_TRUNC && typePos >= BIO_LIMIT) return fullBio.slice(0, BIO_LIMIT) + (ellShown ? '…' : '');
            return fullBio.slice(0, typePos);
          };

          const caret = document.getElementById('type-caret');

          const renderTyped = () => {
            if (flagLocked) {
              if (caret) caret.style.display = 'none';
              return;
            }
            bioEl.textContent = bioText();
            if (bioExpanded) {
              bioMore.textContent = moreBio.slice(0, morePos);
              bioMore.classList.toggle('show', morePos > 0);
            } else {
              bioMore.textContent = '';
              bioMore.classList.remove('show');
            }
            bioWrap.classList.toggle('bio-expanded', bioExpanded);
            bioToggle.setAttribute('aria-expanded', bioExpanded ? 'true' : 'false');
            bioToggle.setAttribute('aria-label', bioExpanded ? '收起简介' : '展开简介');

            /* 光标跟着打字位置：短简介打完 → 跟着打详细简介 */
            if (caret) {
              caret.style.display = '';
              const inMore = bioExpanded && typePos >= fullBio.length && morePos > 0;
              if (inMore) {
                if (caret.parentNode !== bioMore) bioMore.appendChild(caret);
              } else {
                if (caret.parentNode !== bioWrap) bioWrap.insertBefore(caret, bioToggle);
              }
            }
          };

          const stopTyping = () => { if (typeTimer) { clearInterval(typeTimer); typeTimer = 0; } };

          const typeStep = () => {
            if (!bioExpanded) {
              /* 收起：打满 BIO_LIMIT → 打出省略号 → 停 */
              if (typePos < BIO_LIMIT && typePos < fullBio.length) {
                typePos += 1;
              } else if (BIO_TRUNC && !ellShown) {
                ellShown = true;
              } else {
                stopTyping();
                return;
              }
            } else {
              /* 展开：继续把 fullBio 剩余打完，再续打详细简介 */
              ellShown = false;
              if (typePos < fullBio.length) typePos += 1;
              else if (morePos < moreBio.length) morePos += 1;
              else { stopTyping(); return; }
            }
            renderTyped();
          };

          const ensureTyping = () => {
            if (typeTimer || flagLocked) return;
            typeTimer = setInterval(typeStep, TYPE_MS);
          };

          const setBioExpanded = (open) => {
            bioExpanded = open;
            if (open) {
              ellShown = false;
            } else if (BIO_TRUNC && typePos >= BIO_LIMIT) {
              ellShown = true;   /* 收起时省略号立即可见，不再“打”一遍 */
            }
            renderTyped();
            ensureTyping();
            store.set('bgm-bio', open ? '1' : '0');
          };

          /* 减动效用户：跳过打字机，直接全量显示 */
          if (reducedMotion) {
            typePos = fullBio.length;
            morePos = moreBio.length;
            ellShown = true;
          }

          bioToggle.addEventListener('click', () => setBioExpanded(!bioExpanded));

          const CORE_VALUES = pickText('flag_values', '富强 民主 文明 和谐 自由 平等 公正 法治 爱国 敬业 诚信 友善');

          const bioSwap = (text) => {
            if (!bioEl) return;
            if (text === null) {
              renderTyped();
              ensureTyping();
            } else {
              stopTyping();
              bioEl.textContent = text;
              bioMore.textContent = '';
              bioMore.classList.remove('show');
              if (caret) caret.style.display = 'none';
            }
          };

          /* 恢复上次的展开状态（有记忆/用户默认），没存过就默认展开 */
          const savedBioState = store.get('bgm-bio');
          if (savedBioState !== null) setBioExpanded(savedBioState === '1');
          renderTyped();
          ensureTyping();
          const linkHref = safeUrl(data.link_url);
          if (linkHref) {
            const linkContainer = document.getElementById('meta-link-container');
            const linkEl = document.getElementById('meta-link');
            linkEl.href = linkHref;
            linkEl.textContent = data.link_text || data.link_url;
            linkEl.rel = 'noopener noreferrer';
            linkContainer.style.display = 'flex';
          }

          if (data.birth_info) {
            const birthContainer = document.getElementById('meta-birth-container');
            document.getElementById('meta-birth').textContent = data.birth_info;
            birthContainer.style.display = 'flex';
          }

          /* 技术徽章：单行靠左，超宽时按 411 设计列宽自动缩放 */
          const techBadges = document.getElementById('tech-badges');
          if (techBadges) {
            const fitBadges = () => {
              techBadges.style.transform = '';
              techBadges.style.marginBottom = '';
              const w = techBadges.scrollWidth;
              const pw = techBadges.parentElement ? techBadges.parentElement.clientWidth : 0;
              if (pw > 0 && w > pw) {
                const k = pw / w;
                techBadges.style.transform = 'scale(' + k.toFixed(3) + ')';
                /* 缩放补偿：保持与下方分享按钮 5px 的间距 */
                techBadges.style.marginBottom = (5 - techBadges.offsetHeight * (1 - k)).toFixed(1) + 'px';
              }
            };
            if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitBadges);
            setTimeout(fitBadges, 600);
            window.addEventListener('resize', fitBadges);
            techBadges.querySelectorAll('img').forEach((im) => {
              im.addEventListener('load', fitBadges);
              if (im.complete) fitBadges();
            });
          }

          /* ---------- 图片展示区：上=展示窗口，下=卡片（离焦点越远越暗越模糊） ---------- */
          const gallerySection = document.getElementById('gallery-section');
          const galleryStack = document.getElementById('gallery-stack');
          const galleryStage = document.getElementById('gallery-stage');
          if (gallerySection && galleryStack && galleryStage) {
            /* Cookie 里自定义：数量 + 每张链接（空 = 默认），支持 GIF */
            const defGallery = Array.isArray(data.gallery) ? data.gallery.filter(Boolean) : [];
            const udGal = readUserDefaults();
            let gCount = parseInt(udGal.gallery_count, 10);
            if (!(gCount >= 1 && gCount <= 8)) gCount = defGallery.length || 4;
            const gList = [];
            for (let gi = 1; gi <= gCount; gi++) {
              const u = String(udGal['gallery_img_' + gi] || '').trim();
              gList.push(u || (defGallery[gi - 1] || ''));
            }
            /* GitHub 加速频道：原链最稳放最前，再 jsDelivr → statically → ghproxy */
            const galleryChannels = (u) => {
              const io = u.match(/^https?:\/\/([^.]+)\.github\.io\/(.+)$/);
              if (!io) return [{ type: -1, url: u }];
              const user = io[1];
              const p = io[2];
              const br = 'main';
              return [
                { type: 3, url: u },
                { type: 0, url: 'https://cdn.jsdelivr.net/gh/' + user + '/' + user + '.github.io@' + br + '/' + p },
                { type: 1, url: 'https://cdn.statically.io/gh/' + user + '/' + user + '.github.io/' + br + '/' + p },
                { type: 2, url: 'https://ghproxy.net/https://raw.githubusercontent.com/' + user + '/' + user + '.github.io/' + br + '/' + p }
              ];
            };
            /* 没写扩展名时：大小写全覆盖地试 png/jpg/jpeg/gif */
            const withExts = (u) => {
              if (/\.[a-zA-Z0-9]{2,5}(\?.*)?$/.test(u)) return [u];
              const out = [];
              ['png', 'jpg', 'jpeg', 'gif', 'PNG', 'JPG', 'JPEG', 'GIF'].forEach((e) => { out.push(u + '.' + e); });
              return out;
            };
            /* 一张图可能有多个可能的位置（img/ 或 profile/img/），逐个找 */
            const galSrcs = (def) => {
              const io = def.match(/^https?:\/\/([^.]+)\.github\.io\/profile\/img\/(.+)$/);
              if (io) return [def, 'https://' + io[1] + '.github.io/img/' + io[2]];
              return [def];
            };
            const loadCardImg = (card, i, srcs, onDone) => {
              /* 两段式：先全部走原链（404 秒回），找不到才上代理加速 */
              const origCands = [];
              const proxyCands = [];
              srcs.forEach((src) => {
                withExts(src).forEach((v) => {
                  origCands.push({ type: 3, url: v });
                  galleryChannels(v).slice(1).forEach((c) => proxyCands.push(c));
                });
              });
              const cands = origCands.concat(proxyCands);
              const memo = store.get('gallery-ch-' + i);
              const order = [];
              if (memo !== null) {
                const m = Number(memo);
                if (m >= 0 && m < cands.length) order.push(cands[m]);
              }
              cands.forEach((c) => { if (order.indexOf(c) < 0) order.push(c); });
              const done = () => { if (typeof onDone === 'function') onDone(); };
              const tryNext = (idx) => {
                if (idx >= order.length) {
                  card.classList.add('no-img');   /* 全部失败：显示黑底名字占位 */
                  done();
                  return;
                }
                const im = new Image();
                const t = setTimeout(() => { im.src = ''; tryNext(idx + 1); }, 3500);
                im.onload = () => {
                  clearTimeout(t);
                  card.classList.remove('no-img');   /* 加载成功：隐藏占位 */
                  card.dataset.src = order[idx].url;
                  store.set('gallery-ch-' + i, String(cands.indexOf(order[idx])));
                  card.style.backgroundImage = "url('" + (safeCssUrl(order[idx].url) || '') + "')";
                  if (Number(card.dataset.i) === focus) setStage(card.dataset.src);
                  done();
                };
                im.onerror = () => { clearTimeout(t); tryNext(idx + 1); };
                im.src = order[idx].url;
              };
              tryNext(0);
            };
            if (gList.length) {
              gallerySection.hidden = false;
              const n = gList.length;
              const CARD = 88;
              const spread = 44;   /* 紧凑堆叠：每张只露出前一张的一半，像一摞卡片 */
              let focus = 0;
              const imgA = document.getElementById('stage-img-a');
              const imgB = document.getElementById('stage-img-b');
              let stageLayer = 0;   /* 0 = A 在显示，1 = B 在显示 */
              const setStage = (src) => {
                const target = stageLayer === 0 ? imgB : imgA;
                const old = stageLayer === 0 ? imgA : imgB;
                target.src = src || '';
                void target.offsetWidth;   /* 强制回流，保证交叉淡入过渡触发 */
                target.classList.add('on');
                old.classList.remove('on');
                stageLayer = stageLayer === 0 ? 1 : 0;
              };
              const cards = [];
              const nameVeil = String((data && data.display_name) || '');
              if (galleryStage) {
                const sv = document.getElementById('gallery-stage-veil');
                if (sv) sv.textContent = nameVeil;
              }
              gList.forEach((src, i) => {
                const c = document.createElement('div');
                c.className = 'gallery-card';
                c.dataset.i = i;
                c.style.backgroundImage = "url('" + (safeCssUrl(src) || '') + "')";
                /* 加载失败占位：黑底 + 名字（负 z-index 垫在背景图下） */
                const veil = document.createElement('span');
                veil.className = 'gallery-card-veil';
                veil.textContent = nameVeil;
                c.appendChild(veil);
                galleryStack.appendChild(c);
                cards.push(c);
              });
              /* 一张一张按顺序加载：第 1 张成功 → 第 2 张 → 第 3 张…… */
              const gLoaded = new Set();
              const kickNext = () => {
                for (let j = 0; j < cards.length; j++) {
                  if (!gLoaded.has(j)) {
                    gLoaded.add(j);
                    loadCardImg(cards[j], j, galSrcs(gList[j]), kickNext);
                    return;
                  }
                }
              };
              /* 用户点了没加载的：立刻加载这张，完了继续排队 */
              const ensureLoaded = (i) => {
                if (i < 0 || i >= cards.length || gLoaded.has(i)) return;
                gLoaded.add(i);
                loadCardImg(cards[i], i, galSrcs(gList[i]), kickNext);
              };
              const paint = () => {
                cards.forEach((el, i) => {
                  const d = Math.abs(i - focus);   /* 离焦点距离 */
                  const dim = Math.max(0.22, 1 - d * 0.22).toFixed(2);
                  const blurPx = Math.min(4, d * 1.4).toFixed(1);
                  el.style.filter = 'brightness(' + dim + ') blur(' + blurPx + 'px)';
                  el.style.zIndex = 60 - d * 2;
                  /* 基础位移 + 鼠标/陀螺仪轻微跟从 */
                  el.style.transform = 'translateX(' + (i * spread) + 'px)'
                    + (d === 0 ? ' translateY(-4px) scale(1.06)' : '')
                    + ' translate(calc(var(--gal-x, 0) * 5px), calc(var(--gal-y, 0) * 4px))';
                });
                setStage(cards[focus] ? (cards[focus].dataset.src || '') : '');
              };
              const focusCard = (c) => {
                focus = Number(c.dataset.i);
                ensureLoaded(focus);   /* 点到的这张立刻加载 */
                paint();
              };
              cards.forEach((el) => {
                /* 点击 = 暂停只播这张；再点同一张 = 继续循环 */
                el.addEventListener('click', () => {
                  if (paused && focus === Number(el.dataset.i)) {
                    paused = false;
                    showToast('继续循环播放', 1200);
                    scheduleAuto();
                  } else {
                    paused = true;
                    if (autoTimer) clearTimeout(autoTimer);
                    focusCard(el);
                    showToast('已暂停：只播这张', 1200);
                  }
                });
                /* 暂停期间悬停不再切焦点，显示始终停在被点的那张 */
                el.addEventListener('mouseenter', () => { if (!paused) focusCard(el); });
              });
              paint();
              setStage('');
              imgA.classList.add('on');
              kickNext();   /* 从第 1 张开始顺序加载 */

              /* ---------- 自动轮播：每张 1.5 秒，高速渐变替换；暂停时不动 ---------- */
              let autoTimer = 0;
              let paused = false;
              const scheduleAuto = () => {
                if (autoTimer) clearTimeout(autoTimer);
                autoTimer = setTimeout(() => {
                  if (paused) return;   /* 暂停中不轮播 */
                  focus = (focus + 1) % n;
                  ensureLoaded(focus);   /* 轮到还没加载就先加载它 */
                  paint();
                  scheduleAuto();
                }, 1500);
              };
              scheduleAuto();

              /* ---------- 陀螺仪/鼠标跟从（只有展示区在视口内才计算，省电省 CPU） ---------- */
              const root = document.documentElement;
              const setGal = (nx, ny) => {
                root.style.setProperty('--gal-x', nx.toFixed(3));
                root.style.setProperty('--gal-y', ny.toFixed(3));
              };
              let galVisible = !gallerySection.hidden;
              window.__galVisible = galVisible;
              if ('IntersectionObserver' in window) {
                const vio = new IntersectionObserver((es) => {
                  es.forEach((en) => {
                    galVisible = en.isIntersecting;
                    window.__galVisible = galVisible;
                    if (!galVisible) setGal(0, 0);   /* 离开视野就归零 */
                  });
                }, { threshold: 0.05 });
                vio.observe(gallerySection);
              }
              const finePtr = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
              if (finePtr) {
                /* 电脑：全部始终面朝鼠标；展示图中等幅度 3D 偏转 */
                galleryStage.style.setProperty('--gal-follow', '1');
                let gTick = false;
                let gx = 0;
                let gy = 0;
                document.addEventListener('mousemove', (e) => {
                  if (gallerySection.hidden || !galVisible) return;   /* 不可见不算 */
                  gx = (e.clientX / window.innerWidth) * 2 - 1;
                  gy = (e.clientY / window.innerHeight) * 2 - 1;
                  if (gTick) return;
                  gTick = true;
                  requestAnimationFrame(() => {
                    gTick = false;
                    setGal(gx, gy);
                  });
                });
                document.addEventListener('mouseleave', () => { if (!gallerySection.hidden && galVisible) setGal(0, 0); });
              } else {
                /* 手机：卡片始终跟陀螺仪；展示图点一下才开始跟 */
                galleryStage.style.setProperty('--gal-follow', '0');
                galleryStage.addEventListener('click', () => {
                  const f = galleryStage.style.getPropertyValue('--gal-follow') === '1' ? '0' : '1';
                  galleryStage.style.setProperty('--gal-follow', f);
                  showToast(f === '1' ? '展示图开始跟随陀螺仪' : '展示图停止跟随', 1400);
                });
              }
            }
          }

          if (data.join_date) {
            const joinContainer = document.getElementById('meta-join-container');
            document.getElementById('meta-join').textContent = data.join_date;
            joinContainer.style.display = 'flex';
          }

          SVG_DATA = svg || {};
          applySvg();
          renderSocials(data.socials);
          if (store.get('bgm-socials') === '1') {
            socialBox.classList.add('expanded');
            socialToggle.setAttribute('aria-expanded', 'true');
            socialToggle.setAttribute('aria-label', '收起更多');
          }

          /* ---------- 背景音乐：仿 Audio Test —— 多源逐个尝试 + 打开即自动播放 ---------- */
          const bgmNode = document.getElementById('bgm');

          /* 自定义音乐网址（弹窗里确认后生效）：有值就只播它；清空则恢复原来的音乐 */
          let bgmCustomUrl = (() => {
            let v = '';
            try { v = localStorage.getItem('bgm-music-url') || ''; } catch (e) {  }
            v = String(v).trim();
            return /^(https?:\/\/|\.\/)/i.test(v) ? v : '';
          })();

          /* 加速源顺序 = 尝试顺序；有自定义网址时它独占列表。
             profile.json 的 bgm_channels 优先，末尾自动把 bgm_url 原站当兜底；
             上次播成功的源会记到 localStorage，下次直接排到最前。 */
          const buildBgmChannels = () => {
            if (bgmCustomUrl) return [bgmCustomUrl];
            const list = Array.isArray(data.bgm_channels)
              ? data.bgm_channels.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim())).map((u) => u.trim())
              : [];
            const direct = String(data.bgm_url || '').trim();
            if (direct && list.indexOf(direct) === -1) list.push(direct);
            try {
              const saved = localStorage.getItem('bgm-channel');
              const k = saved ? list.indexOf(saved) : -1;
              if (k > 0) { list.splice(k, 1); list.unshift(saved); }
            } catch (e) {  }
            return list;
          };
          let bgmChannelList = buildBgmChannels();

          const BGM_START_TIMEOUT = 15000;  /* 一个源 15 秒完全没数据才算死；CDN 首字节慢不代表坏 */
          const BGM_STALL_TIMEOUT = 12000;  /* 播放中卡 12 秒换下一个，并从原进度续播 */

          let bgmIdx = 0;
          let bgmStarted = false;
          let bgmTimer = 0;
          let bgmStallTimer = 0;
          let bgmToastAt = 0;

          const bgmToast = (text, ms) => {
            const now = Date.now();
            if (now - bgmToastAt < 1200) return;
            bgmToastAt = now;
            showToast(text, ms || 2600);
          };

          const bgmClearTimers = () => {
            if (bgmTimer) { clearTimeout(bgmTimer); bgmTimer = 0; }
            if (bgmStallTimer) { clearTimeout(bgmStallTimer); bgmStallTimer = 0; }
          };

          const bgmAttemptPlay = () => {
            if (!bgmNode || !bgmNode.src) return;
            const p = bgmNode.play();
            /* 自动播放被拦会走 NotAllowedError：不换源，数据继续加载，等下一次手势补播放；
               图标此时应停在「可播放」（musicOff）状态。其它错误由 error 事件统一换源。 */
            if (p && typeof p.catch === 'function') p.catch((err) => {
              if (err && err.name === 'NotAllowedError' && !bgmStarted) setIcon(btnMusic, 'musicOff');
            });
          };

          const bgmTryNext = (resumeAt) => {
            if (!bgmNode) return;
            if (bgmIdx >= bgmChannelList.length) {
              bgmClearTimers();
              setIcon(btnMusic, 'musicOff');
              bgmToast('音乐加载失败：所有加速源都不可用', 4000);
              return;
            }
            bgmNode.src = bgmChannelList[bgmIdx];
            bgmIdx += 1;
            bgmClearTimers();
            if (resumeAt) {
              bgmNode.addEventListener('loadedmetadata', () => {
                try { bgmNode.currentTime = resumeAt; } catch (e) {  }
              }, { once: true });
            }
            try { bgmNode.load(); } catch (e) {  }

            /* 一个源 6 秒没任何数据就换下一个（数据慢但已经来了就不换） */
            bgmTimer = setTimeout(() => {
              bgmTimer = 0;
              if (bgmStarted || bgmNode.readyState >= 2) return;
              bgmToast('加速源 ' + bgmIdx + ' 没响应，换下一个', 1600);
              bgmTryNext(0);
            }, BGM_START_TIMEOUT);

            bgmAttemptPlay();
          };

          if (bgmNode && bgmChannelList.length) {
            bgmNode.loop = true;
            bgmNode.volume = typeof data.bgm_volume === 'number' ? Math.min(1, Math.max(0, data.bgm_volume)) : 0.6;

            bgmNode.addEventListener('playing', () => {
              bgmStarted = true;
              bgmClearTimers();
              setIcon(btnMusic, 'musicOn');
              btnMusic.setAttribute('aria-label', '暂停音乐');
              try { localStorage.setItem('bgm-channel', bgmNode.src); } catch (e) {  }
              ['pointerdown', 'touchstart', 'click', 'keydown'].forEach((ev) => {
                document.removeEventListener(ev, unlockBgm);
              });
            });

            bgmNode.addEventListener('pause', () => {
              if (!bgmNode.ended) {
                setIcon(btnMusic, 'musicOff');
                btnMusic.setAttribute('aria-label', '播放音乐');
              }
            });

            bgmNode.addEventListener('error', () => {
              if (bgmStarted) return;
              bgmToast('加速源 ' + bgmIdx + ' 出错，换下一个', 1400);
              bgmTryNext(0);
            });

            /* 播放中卡住（网速不够）也自动换源，并从当前进度续上 */
            bgmNode.addEventListener('waiting', () => {
              if (!bgmStarted || bgmStallTimer) return;
              bgmStallTimer = setTimeout(() => {
                bgmStallTimer = 0;
                const at = bgmNode.currentTime || 0;
                if (bgmIdx < bgmChannelList.length) {
                  bgmStarted = false;
                  bgmToast('播放卡顿，切换加速源续播', 1800);
                  bgmTryNext(at);
                }
              }, BGM_STALL_TIMEOUT);
            });
            bgmNode.addEventListener('timeupdate', () => {
              if (bgmStallTimer) { clearTimeout(bgmStallTimer); bgmStallTimer = 0; }
            });

            /* 自动播放被拦时，任何一次手势都补一次播放（用户默认暂停时不补） */
            const unlockBgm = () => { if (!bgmStarted && (store.get('music_state') || 'playing') !== 'paused') bgmAttemptPlay(); };
            ['pointerdown', 'touchstart', 'click', 'keydown'].forEach((ev) => {
              document.addEventListener(ev, unlockBgm, { passive: true });
            });

            /* 初始先显示「可播放」图标：自动播放成功会被 playing 事件翻成「播放中」 */
            setTimeout(() => setIcon(btnMusic, 'musicOff'), 0);
            /* 用户默认「音乐状态=暂停」时打开页面不自动播放 */
            if ((store.get('music_state') || 'playing') === 'paused') {
              showToast('音乐默认暂停', 1400);
            } else {
              bgmTryNext(0);   /* 打开页面立即开始尝试自动播放 */
            }
          }
          /* ---------- 工具栏按钮 ---------- */
          const setIcon = (el, key) => {
            if (!el) return;
            const svg = el.querySelector('svg');
            const d = SVG_DATA.ui && SVG_DATA.ui[key];
            if (svg && d) svg.innerHTML = '<path fill-rule="evenodd" d="' + d + '"/>';
          };

          const bgmEl = document.getElementById('bgm');
          const btnMusic = document.getElementById('btn-music');
          const btnReplay = document.getElementById('btn-replay');
          const btnWeather = document.getElementById('btn-weather');
          const btnTheme = document.getElementById('btn-theme');
          const btnGlass = document.getElementById('btn-glass');

          /* 音乐按钮：能播就显示「播放中」图标；自动播放被拦时显示「可播放」图标，
             点一下补播放；播放中再点就暂停。全部源失败过的话，再点会从头重试一遍。 */
          btnMusic.addEventListener('click', () => {
            if (!bgmEl) return;
            if (!bgmEl.paused) {
              bgmEl.pause();
              setIcon(btnMusic, 'musicOff');
              store.set('music_state', 'paused');
              showToast('音乐已暂停', 1400);
              return;
            }
            if (bgmIdx >= bgmChannelList.length) {
              bgmIdx = 0;
              bgmTryNext(0);
            }
            const p = bgmEl.play();
            if (p && typeof p.then === 'function') {
              p.then(() => { setIcon(btnMusic, 'musicOn'); store.set('music_state', 'playing'); }).catch(() => {});
            }
          });

          btnReplay.addEventListener('click', () => {
            if (!bgmEl) return;
            if (bgmIdx >= bgmChannelList.length) bgmIdx = 0;
            try { bgmEl.currentTime = 0; } catch (e) {}
            const p = bgmEl.play();
            if (p && typeof p.then === 'function') {
              p.then(() => setIcon(btnMusic, 'musicOn')).catch(() => {});
            }
          });

          /* ---------- 音乐网址弹窗 ---------- */
          const modalOverlay = document.getElementById('modal-overlay');
          const modalInput = document.getElementById('modal-input');
          const btnMusicUrl = document.getElementById('btn-music-url');
          const modalColorBg = document.getElementById('modal-color-bg');
          const modalColorText = document.getElementById('modal-color-text');
          const modalColorAccent = document.getElementById('modal-color-accent');

          const closeMusicUrlModal = () => {
            if (!modalOverlay || modalOverlay.hidden || modalOverlay.classList.contains('closing')) return;
            modalOverlay.classList.add('closing');
            setTimeout(() => {
              modalOverlay.hidden = true;
              modalOverlay.classList.remove('closing');
              document.documentElement.classList.remove('modal-open');
            }, 300);
          };

          const revertColorPreview = () => {
            customBg = store.get('bgm-color-bg') || '';
            customText = store.get('bgm-color-text') || '';
            customAccent = store.get('bgm-color-accent') || '';
            pulseThemeAnim();
            applyThemeForMode(themeMode);
            syncIframeState();
          };

          const bindColorInput = (el, setVar) => {
            if (!el) return;
            el.addEventListener('input', () => {
              const hex = /^#[0-9a-fA-F]{6}$/.test(el.value || '') ? el.value : '';
              setVar(hex);
              applyCustomOverrides();   /* 只预览，不保存 */
            });
          };
          bindColorInput(modalColorBg, (v) => { customBg = v; });
          bindColorInput(modalColorText, (v) => { customText = v; });
          bindColorInput(modalColorAccent, (v) => { customAccent = v; });

          const applyCustomMusic = () => {
            bgmIdx = 0;
            bgmStarted = false;
            bgmClearTimers();
            bgmChannelList = buildBgmChannels();
            bgmTryNext(0);
          };

          const currentVar = (name, fallback) => {
            const v = getComputedStyle(document.documentElement).getPropertyValue(name);
            return (v && v.trim()) ? v.trim() : fallback;
          };

          btnMusicUrl.addEventListener('click', () => {
            if (!modalOverlay || !modalInput) return;
            modalInput.value = bgmCustomUrl;
            if (modalColorBg) modalColorBg.value = customBg || currentVar('--color-bg', '#04070a');
            if (modalColorText) modalColorText.value = customText || currentVar('--color-text', '#e7e9ea');
            if (modalColorAccent) modalColorAccent.value = customAccent || currentVar('--color-accent', '#1d9bf0');
            modalOverlay.classList.remove('closing');
            modalOverlay.hidden = false;
            document.documentElement.classList.add('modal-open');
            setTimeout(() => { try { modalInput.focus(); } catch (e) {  } }, 30);
          });

          document.getElementById('modal-cancel').addEventListener('click', () => {
            revertColorPreview();
            closeMusicUrlModal();
          });

          document.getElementById('modal-confirm').addEventListener('click', () => {
            /* 三个颜色分别提交（与上次保存值不同才写存储） */
            let colorChanged = false;
            const commitColor = (el, key, setVar) => {
              if (!el) return;
              const hex = /^#[0-9a-fA-F]{6}$/.test(el.value || '') ? el.value : '';
              if (hex && hex !== (store.get(key) || '')) {
                setVar(hex);
                store.set(key, hex);
                colorChanged = true;
              }
            };
            commitColor(modalColorBg, 'bgm-color-bg', (v) => { customBg = v; });
            commitColor(modalColorText, 'bgm-color-text', (v) => { customText = v; });
            commitColor(modalColorAccent, 'bgm-color-accent', (v) => { customAccent = v; });
            /* 界面颜色改过 → 切到「主题色」档 */
            if (customBg) {
              themeMode = 'custom';
              isNight = true;
              store.set('bgm-theme', 'custom');
              setIcon(btnTheme, 'palette');
              btnTheme.setAttribute('aria-label', '主题色');
            }
            const v = modalInput ? modalInput.value.trim() : '';
            if (v === bgmCustomUrl) {
              if (colorChanged) { pulseThemeAnim(); applyThemeForMode(themeMode); syncIframeState(); showToast('主题色已更新', 1400); }
              closeMusicUrlModal();
              return;
            }
            if (!v) {
              store.set('bgm-music-url', '');
              bgmCustomUrl = '';
              showToast('已恢复原来的音乐', 1800);
            } else if (!/^(https?:\/\/|\.\/)/i.test(v)) {
              showToast('网址格式不对：要以 http(s):// 或 ./ 开头', 2800);
              return;
            } else {
              store.set('bgm-music-url', v);
              bgmCustomUrl = v;
              showToast('已切换音乐', 1800);
            }
            applyCustomMusic();
            pulseThemeAnim();
            applyThemeForMode(themeMode);
            syncIframeState();
            if (colorChanged) showToast('主题色已更新', 1400);
            closeMusicUrlModal();
          });

          modalOverlay.addEventListener('click', (e) => {
            if (e.target === modalOverlay) closeMusicUrlModal();
          });
          /* 弹窗打开期间：滚轮和触摸都别滚动底下的页面 */
          modalOverlay.addEventListener('wheel', (e) => {
            if (e.cancelable) e.preventDefault();
          }, { passive: false });
          modalOverlay.addEventListener('touchmove', (e) => {
            if (e.cancelable) e.preventDefault();
          }, { passive: false });

          document.addEventListener('keydown', (e) => {
            if (!modalOverlay || modalOverlay.hidden) return;
            if (e.key === 'Escape') closeMusicUrlModal();
            else if (e.key === 'Enter') document.getElementById('modal-confirm').click();
          });

          /* ---------- 天气粒子 ---------- */
          /* 七个效果，按你说的顺序：没效果 → 下雨 → 背景图下雨 → 下雪 → 背景图下雪 → 下emoji雨 → 背景图下emoji雨 */
          const WEATHER_SEQ = ['none', 'rain', 'bgRain', 'snow', 'bgSnow', 'emojiFull', 'emoji'];
          let weatherMode = WEATHER_SEQ.indexOf(String(data.weather_default || '')) >= 0 ? String(data.weather_default) : 'bgRain';
          /* 用户默认「当前天气模式」优先 */
          const savedWeatherState = store.get('weather_state');
          if (savedWeatherState && WEATHER_SEQ.indexOf(savedWeatherState) >= 0) weatherMode = savedWeatherState;
          let weatherIndex = Math.max(0, WEATHER_SEQ.indexOf(weatherMode));
          let particles = [];
          let rafId = null;

          const isDay = () => document.documentElement.classList.contains('day');
          const isFull = () => weatherMode === 'rain' || weatherMode === 'snow' || weatherMode === 'emojiFull';
          const kindOf = () => (weatherMode === 'rain' || weatherMode === 'bgRain') ? 'rain'
            : (weatherMode === 'snow' || weatherMode === 'bgSnow') ? 'snow'
            : (weatherMode === 'emoji' || weatherMode === 'emojiFull') ? 'emoji' : 'none';

          const activeCanvas = () => (isFull() ? canvasMain : canvasBg);
          const activeCtx = () => (isFull() ? ctxMain : ctxBg);

          const setupCanvas = (c, ctx) => {
            if (!c || !ctx) return { W: 0, H: 0 };
            syncCanvasSize(c, ctx);
            const rect = c.getBoundingClientRect();
            return { W: Math.max(1, Math.round(rect.width)), H: Math.max(1, Math.round(rect.height)) };
          };

          const buildParticles = (W, H) => {
            particles = [];
            const kind = kindOf();
            if (kind === 'rain') {
              const n = Math.min(220, Math.round(W / 2.2));
              for (let i = 0; i < n; i++) {
                particles.push({
                  x: Math.random() * W, y: Math.random() * H,
                  len: 8 + Math.random() * 14, spd: 6 + Math.random() * 7,
                  a: 0.14 + Math.random() * 0.32
                });
              }
            } else if (kind === 'snow') {
              const n = Math.min(150, Math.round(W / 4.5));
              for (let i = 0; i < n; i++) {
                particles.push({
                  x: Math.random() * W, y: Math.random() * H,
                  r: 0.7 + Math.random() * 1.7, spd: 0.35 + Math.random() * 0.85,
                  drift: 0.3 + Math.random() * 0.7, phase: Math.random() * 6.28,
                  a: 0.35 + Math.random() * 0.5
                });
              }
            } else if (kind === 'emoji') {
              /* 掉 emoji：数量/列表可配置；先让每一种都掉一遍，之后才随机重复 */
              const list = (Array.isArray(data.emoji_rain_list)
                  ? data.emoji_rain_list.filter((e) => typeof e === 'string' && e.trim())
                  : [])
                .map((e) => e.trim());
              const emojis = list.length ? list : ['⛄', '👻', '🐦', '🎯', '🎨', '🦈', '🚫', '🥲', '😶', '🥵', '👽', '👾', '🐦‍⬛', '🎲', '🧸', '🎹', '🧰', '🍔', '🍕', '🍿', '🧇', '🍞', '🥯', '🧊', '🫐', '🥬', '🥕', '🌕', '🔥', '❄️'];
              const count = Math.max(1, Math.min(150, (typeof data.emoji_rain_count === 'number' && isFinite(data.emoji_rain_count))
                ? Math.round(data.emoji_rain_count) : 40));
              const deck = emojis.slice();
              const shuffle = () => {
                for (let i = deck.length - 1; i > 0; i--) {
                  const j = (Math.random() * (i + 1)) | 0;
                  const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
                }
              };
              shuffle();
              for (let i = 0; i < count; i++) {
                if (i > 0 && i % emojis.length === 0) shuffle();   /* 每凑够一轮再随机重复 */
                const full = isFull();   /* 满屏档表情更大，雨势感更强 */
                particles.push({
                  x: Math.random() * W, y: Math.random() * H,
                  emoji: deck[i % emojis.length],
                  size: (full ? 18 : 13) + Math.random() * (full ? 12 : 9),
                  spd: 1.1 + Math.random() * 1.6,
                  sway: 0.4 + Math.random() * 0.9,
                  phase: Math.random() * 6.28
                });
              }
            }
          };

          /* 雨滴按透明度分桶批量描边：每帧 stroke 次数从「粒子数」降到 8 次，
             同时避免每颗粒子每帧拼一次 rgba() 字符串（GC 抖动的主要来源）。 */
          const RAIN_BUCKETS = 8;
          const RAIN_ALPHA_STEP = 0.05;
          const rainPaths = new Array(RAIN_BUCKETS);
          const rainUsed = new Array(RAIN_BUCKETS);

          const drawWeather = () => {
            const c = activeCanvas();
            const ctx = activeCtx();
            if (!c || !ctx) { rafId = null; return; }
            const dprNow = Math.min(window.devicePixelRatio || 1, 2);
            const W = c.width / dprNow;
            const H = c.height / dprNow;
            ctx.clearRect(0, 0, W, H);
            const kind = kindOf();
            const day = isDay();
            const col = kind === 'rain'
              ? (day ? '92,112,104' : '176,198,190')
              : (day ? '150,165,180' : '235,242,248');

            if (kind === 'rain') {
              for (let b = 0; b < RAIN_BUCKETS; b++) {
                rainPaths[b] = new Path2D();
                rainUsed[b] = false;
              }
              for (let i = 0; i < particles.length; i++) {
                const p = particles[i];
                let b = Math.round(p.a / RAIN_ALPHA_STEP) - 1;
                if (b < 0) b = 0;
                else if (b > RAIN_BUCKETS - 1) b = RAIN_BUCKETS - 1;
                const path = rainPaths[b];
                path.moveTo(p.x, p.y);
                path.lineTo(p.x - 1.4, p.y + p.len);
                rainUsed[b] = true;
                p.y += p.spd;
                p.x -= 0.4;
                if (p.y > H) { p.y = -p.len; p.x = Math.random() * W; }
              }
              ctx.lineWidth = 1;
              for (let b = 0; b < RAIN_BUCKETS; b++) {
                if (!rainUsed[b]) continue;
                ctx.strokeStyle = 'rgba(' + col + ',' + ((b + 1) * RAIN_ALPHA_STEP).toFixed(2) + ')';
                ctx.stroke(rainPaths[b]);
              }
            } else if (kind === 'emoji') {
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              for (let i = 0; i < particles.length; i++) {
                const p = particles[i];
                /* 顶部 12% 高度内快速淡入 → 底部 35% 高度内缓慢淡出，中间完全清晰 */
                const fadeIn = Math.max(0, Math.min(1, p.y / (H * 0.12)));
                const fadeOut = Math.max(0, Math.min(1, (H - p.y) / (H * 0.35)));
                ctx.globalAlpha = Math.min(fadeIn, fadeOut);
                ctx.font = p.size + 'px system-ui';
                ctx.fillText(p.emoji, p.x + Math.sin(p.phase) * p.sway, p.y);
                p.phase += 0.02;
                p.y += p.spd;
                if (p.y - 20 > H) { p.y = -30 - Math.random() * 40; p.x = Math.random() * W; }
              }
              ctx.globalAlpha = 1;
            } else {
              for (let i = 0; i < particles.length; i++) {
                const p = particles[i];
                ctx.fillStyle = 'rgba(' + col + ',' + p.a + ')';
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r, 0, 6.2832);
                ctx.fill();
                p.phase += 0.012;
                p.y += p.spd;
                p.x += Math.sin(p.phase) * p.drift;
                if (p.y > H) { p.y = -4; p.x = Math.random() * W; }
                if (p.x > W) p.x = -2;
                if (p.x < -2) p.x = W;
              }
            }
            rafId = requestAnimationFrame(drawWeather);
          };

          const clearAll = () => {
            if (ctxMain && canvasMain) ctxMain.clearRect(0, 0, canvasMain.width, canvasMain.height);
            if (ctxBg && canvasBg) ctxBg.clearRect(0, 0, canvasBg.width, canvasBg.height);
          };

          const startWeather = () => {
            if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
            clearAll();
            const root = document.documentElement;
            ['weather-rain', 'weather-snow', 'weather-emoji', 'weather-emojiFull', 'weather-bg-rain', 'weather-bg-snow'].forEach((c) => {
              root.classList.remove(c);
            });
            if (weatherMode === 'rain') root.classList.add('weather-rain');
            else if (weatherMode === 'snow') root.classList.add('weather-snow');
            else if (weatherMode === 'bgRain') root.classList.add('weather-bg-rain');
            else if (weatherMode === 'bgSnow') root.classList.add('weather-bg-snow');
            else if (weatherMode === 'emoji') root.classList.add('weather-emoji');
            else if (weatherMode === 'emojiFull') root.classList.add('weather-emojiFull');
            if (kindOf() === 'none') return;
            const c = activeCanvas();
            const ctx = activeCtx();
            const size = setupCanvas(c, ctx);
            buildParticles(size.W, size.H);
            rafId = requestAnimationFrame(drawWeather);
          };

          /* 画布尺寸统一由 ResizeObserver 驱动（视口变化 / 旋转 / 下拉拉伸都能兜住）。
             雨雪是「从上往下落」，宽度变了才需要重建粒子；纯高度变化（下拉拉伸横幅）
             只同步画布尺寸，避免拉伸过程中反复重排 200 多个雨滴造成掉帧。 */
          let lastWeatherWidth = 0;
          const handleCanvasResize = () => {
            if (!canvasBg || !ctxBg) return;
            const before = canvasBg.width + 'x' + canvasBg.height + '/' + (canvasMain ? canvasMain.width + 'x' + canvasMain.height : '');
            syncCanvasSize(canvasBg, ctxBg);
            syncCanvasSize(canvasMain, ctxMain);
            const after = canvasBg.width + 'x' + canvasBg.height + '/' + (canvasMain ? canvasMain.width + 'x' + canvasMain.height : '');
            if (before === after) return;
            if (kindOf() === 'none') return;
            const rect = activeCanvas().getBoundingClientRect();
            const w = Math.max(1, Math.round(rect.width));
            if (Math.abs(w - lastWeatherWidth) < 2) return;
            lastWeatherWidth = w;
            buildParticles(w, Math.max(1, Math.round(rect.height)));
          };

          if (window.ResizeObserver) {
            const ro = new ResizeObserver(handleCanvasResize);
            if (canvasBg) ro.observe(canvasBg);
            if (canvasMain) ro.observe(canvasMain);
          } else {
            window.addEventListener('resize', handleCanvasResize);
          }

          const WEATHER_LABEL = {
            rain: '全屏下雨',
            snow: '全屏下雪',
            none: '无天气效果',
            bgRain: '背景图下雨',
            bgSnow: '背景图下雪',
            emoji: '背景Emoji雨',
            emojiFull: 'Emoji雨'
          };

          /* 天气图标：满屏 emoji 用笑脸，背景图 emoji 用「框+笑脸」 */
          const WEATHER_ICON = {
            rain: 'rain', snow: 'snow', none: 'none',
            bgRain: 'bgRain', bgSnow: 'bgSnow',
            emojiFull: 'emoji', emoji: 'emojiBg'
          };

          btnWeather.addEventListener('click', () => {
            weatherIndex = (weatherIndex + 1) % WEATHER_SEQ.length;
            weatherMode = WEATHER_SEQ[weatherIndex];
            store.set('weather_state', weatherMode);
            setIcon(btnWeather, WEATHER_ICON[weatherMode] || weatherMode);
            btnWeather.classList.toggle('on', weatherMode !== 'none');
            showToast(WEATHER_LABEL[weatherMode] || '');
            /* 天气变了，重算闪电计划 */
            scheduleLightning();
            /* 国旗展示期间只记模式，等红旗退场再生效 */
            if (flagLocked) return;
            startWeather();
          });

          /* ---------- 闪电：下雨（全屏/背景图）时随机白闪，1 分钟至少 6 次 ---------- */
          const btnLightning = document.getElementById('btn-lightning');
          const lightningEl = document.getElementById('lightning-flash');
          let lightningTimer = 0;
          const lightningOn = () => store.get('bgm-lightning') === '1';   /* 默认关闭 */
          const scheduleLightning = () => {
            if (lightningTimer) { clearTimeout(lightningTimer); lightningTimer = 0; }
            const active = lightningOn()
              && (weatherMode === 'rain' || weatherMode === 'bgRain')
              && !flagLocked;
            if (!active) return;
            lightningTimer = setTimeout(doFlash, 15000 + Math.random() * 15000);   /* 15s 内至多一次：15–30s 随机 */
          };
          const doFlash = () => {
            if (!lightningEl) return;
            const shots = Math.random() < 0.3 ? 2 : 1;   /* 30% 概率连闪两下 */
            let i = 0;
            const step = () => {
              i++;
              lightningEl.classList.add('on');
              setTimeout(() => lightningEl.classList.remove('on'), 60 + Math.random() * 60);
              if (i < shots) setTimeout(step, 110 + Math.random() * 120);
              else scheduleLightning();
            };
            step();
          };
          if (btnLightning) {
            btnLightning.classList.toggle('on', lightningOn());
            btnLightning.addEventListener('click', () => {
              const on = !lightningOn();
              store.set('bgm-lightning', on ? '1' : '0');
              btnLightning.classList.toggle('on', on);
              showToast(on ? '闪电已开启（下雨时随机闪烁）' : '闪电已关闭', 1400);
              scheduleLightning();
            });
          }
          scheduleLightning();

          /* ---------- 雨滴镜头：玻璃板被打湿，水滴流动+折射；状态记 Cookie，默认关 ---------- */
          const btnRainLens = document.getElementById('btn-rainlens');
          const rainLensEl = document.getElementById('rain-lens');
          const rainLensOn = () => store.get('bgm-rainlens') === '1';
          const buildRainLens = () => {
            if (!rainLensEl || rainLensEl.dataset.built === '1') return;
            rainLensEl.dataset.built = '1';
            const rand = (a, b) => a + Math.random() * (b - a);
            /* 三个深度层：远(挂珠/水痕)、中(水流/融合珠)、近(下落雨滴) */
            const gFar = document.createElement('div');
            gFar.className = 'glass-far';
            const gMid = document.createElement('div');
            gMid.className = 'glass-mid';
            const gNear = document.createElement('div');
            gNear.className = 'glass-near';
            rainLensEl.appendChild(gFar);
            rainLensEl.appendChild(gMid);
            rainLensEl.appendChild(gNear);
            const blobRadius = () => (rand(38, 58) + '% ' + rand(40, 60) + '% ' + rand(36, 58) + '% ' + rand(40, 60) + '% / ' + rand(40, 60) + '% ' + rand(38, 58) + '% ' + rand(42, 60) + '% ' + rand(38, 55) + '%');
            const LENSES = ['url(#dropLens)', 'url(#dropLensB)', 'url(#dropLensC)'];
            /* 一颗雨内部的透镜分区：高光区=高对比、暗部=低对比+加暗、中间区=普通 */
            const buildZones = (d, s) => {
              const shuffled = [...LENSES].sort(() => Math.random() - 0.5);   /* 同一滴雨内透镜不重复 */
              const roles = [
                { c: ' contrast(1.12) brightness(1.02)', off: { l: rand(4, 30), t: rand(2, 25) } },   /* 高光 */
                { c: ' contrast(0.96) brightness(0.94)', off: { l: rand(30, 60), t: rand(25, 55) } },  /* 暗部 */
                { c: ' contrast(1.0)', off: { l: rand(10, 60), t: rand(15, 60) } }                    /* 中间 */
              ];
              const zc = Math.min(roles.length, Math.floor(rand(2, 4)));
              for (let k = 0; k < zc; k++) {
                const z = document.createElement('span');
                z.className = 'zone';
                const zs = s * rand(0.4, 0.75);
                z.style.width = zs + 'px';
                z.style.height = (zs * rand(0.7, 1.2)) + 'px';
                z.style.left = roles[k].off.l + '%';
                z.style.top = roles[k].off.t + '%';
                z.style.borderRadius = blobRadius();
                /* 透镜分区拉长 + 旋转：折射区域不再是圆形 */
                z.style.transform = 'rotate(' + rand(-35, 35).toFixed(0) + 'deg) scaleY(' + rand(0.8, 1.6).toFixed(2) + ')';
                const lens = shuffled[k % shuffled.length];
                z.style.webkitBackdropFilter = lens + ' blur(' + rand(0.3, 0.9).toFixed(2) + 'px)' + roles[k].c;
                z.style.backdropFilter = lens + ' blur(' + rand(0.3, 0.9).toFixed(2) + 'px)' + roles[k].c;
                d.appendChild(z);
              }
              /* 雨滴内部的高清窗口：纯高清，只有极轻微偏移（无模糊无折射） */
              const clear = document.createElement('span');
              clear.className = 'zone clear';
              const cs = s * rand(0.2, 0.4);
              clear.style.width = cs + 'px';
              clear.style.height = (cs * rand(0.8, 1.1)) + 'px';
              clear.style.left = rand(24, 50) + '%';
              clear.style.top = rand(18, 44) + '%';
              clear.style.borderRadius = blobRadius();
              clear.style.transform = 'rotate(' + rand(-25, 25).toFixed(0) + 'deg) scaleY(' + rand(0.9, 1.2).toFixed(2) + ')';
              clear.style.webkitBackdropFilter = 'url(#clearLens) contrast(0.96)';
              clear.style.backdropFilter = 'url(#clearLens) contrast(0.96)';
              d.appendChild(clear);
            };
            /* 拖尾 + 甩出的小水珠（纯折射；湿痕四段渐变，越近越模糊） */
            const buildTail = (d) => {
              const trail = document.createElement('span');
              trail.className = 'wet-trail';
              for (let k = 1; k <= 4; k++) {
                const seg = document.createElement('span');
                seg.className = 'wet-seg s' + k;
                trail.appendChild(seg);
              }
              d.appendChild(trail);
              const mc = Math.floor(rand(2, 4));
              for (let k = 0; k < mc; k++) {
                const m = document.createElement('span');
                m.className = 'micro';
                const ms = rand(1.5, 4);
                m.style.width = ms + 'px';
                m.style.height = (ms * rand(1.1, 1.5)) + 'px';
                m.style.left = rand(10, 80) + '%';
                m.style.top = rand(0, 80) + '%';
                m.style.animationDuration = rand(2, 4) + 's';
                d.appendChild(m);
              }
            };
            const spawnNormal = () => {
              const d = document.createElement('div');
              d.className = 'drop fall';
              const s = rand(6, 30);
              d.style.width = s + 'px';
              d.style.height = (s * rand(0.7, 1.5)) + 'px';
              d.style.left = rand(0, 98) + 'vw';
              d.style.top = rand(0, 88) + 'vh';
              d.style.setProperty('--fall-len', rand(10, 35) + 'vh');
              d.style.setProperty('--sway', rand(1, 4) + 'vw');
              d.style.setProperty('--skew', rand(1, 3).toFixed(1) + 'deg');
              const dur = rand(7, 18);
              d.style.animationDuration = dur + 's';
              d.style.animationTimingFunction = 'cubic-bezier(' + rand(0.05, 0.9).toFixed(2) + ',' + rand(0.05, 0.95).toFixed(2) + ',' + rand(0.1, 0.95).toFixed(2) + ',' + rand(0.05, 0.95).toFixed(2) + ')';
              d.style.animationDelay = (-rand(0, dur)) + 's';
              d.style.setProperty('--trail-h', rand(3, 7) + 'vh');
              buildZones(d, s);
              buildTail(d);
              gNear.appendChild(d);
              return d;
            };
            for (let i = 0; i < 22; i++) spawnNormal();
            /* 融合在一起的水珠（双瓣一体） */
            for (let i = 0; i < 8; i++) {
              const d = document.createElement('div');
              d.className = 'drop fall pair';
              const w = rand(24, 56);
              d.style.width = w + 'px';
              d.style.height = (w * rand(0.75, 1.1)) + 'px';
              d.style.left = rand(0, 96) + 'vw';
              d.style.top = rand(0, 86) + 'vh';
              d.style.setProperty('--fall-len', rand(8, 28) + 'vh');
              const dur = rand(8, 18);
              d.style.animationDuration = dur + 's';
              d.style.animationDelay = (-rand(0, dur)) + 's';
              d.style.setProperty('--trail-h', rand(4, 8) + 'vh');
              buildZones(d, w);
              buildTail(d);
              gMid.appendChild(d);
            }

            /* 靠近的雨滴互相交融，汇聚成更大的雨滴 */
            const spawnMerged = (a, b) => {
              const ra = a.getBoundingClientRect();
              const rb = b.getBoundingClientRect();
              const w = Math.min(64, (ra.width + rb.width) * 0.75);
              const m = document.createElement('div');
              m.className = 'drop fall pair merged';
              m.style.width = w + 'px';
              m.style.height = (w * rand(0.8, 1.05)) + 'px';
              const cx = Math.min(ra.left + ra.width / 2, rb.left + rb.width / 2);
              const cy = Math.min(ra.top + ra.height / 2, rb.top + rb.height / 2);
              m.style.left = (cx / window.innerWidth * 100) + 'vw';
              m.style.top = (cy / window.innerHeight * 100) + 'vh';
              m.style.setProperty('--fall-len', rand(8, 24) + 'vh');
              m.style.setProperty('--sway', rand(1, 3) + 'vw');
              m.style.setProperty('--skew', rand(1, 2.5).toFixed(1) + 'deg');
              m.style.animationDuration = rand(8, 16) + 's';
              m.style.animationDelay = '0s';
              m.style.setProperty('--trail-h', rand(4, 8) + 'vh');
              buildZones(m, w);
              buildTail(m);
              gMid.appendChild(m);
            };
            setInterval(() => {
              if (!rainLensEl || !document.documentElement.classList.contains('rainlens-on')) return;
              const drops = [...rainLensEl.querySelectorAll('.drop.fall:not(.pair):not(.merged)')];
              for (let a = 0; a < drops.length; a++) {
                for (let b = a + 1; b < drops.length; b++) {
                  const ra = drops[a].getBoundingClientRect();
                  const rb = drops[b].getBoundingClientRect();
                  const dx = (ra.left + ra.width / 2) - (rb.left + rb.width / 2);
                  const dy = (ra.top + ra.height / 2) - (rb.top + rb.height / 2);
                  if (Math.hypot(dx, dy) < Math.max(ra.width, rb.width) * 1.2) {
                    spawnMerged(drops[a], drops[b]);
                    drops[a].remove();
                    drops[b].remove();
                    spawnNormal();   /* 补一颗新的，屏幕上的雨滴数保持稳定 */
                    return;
                  }
                }
              }
            }, 3500);
            for (let i = 0; i < 10; i++) {
              const d = document.createElement('div');
              d.className = 'drop sit';
              const s = rand(3, 10);
              d.style.width = s + 'px';
              d.style.height = (s * rand(0.9, 1.3)) + 'px';
              d.style.borderRadius = blobRadius();
              d.style.left = rand(0, 98) + 'vw';
              d.style.top = rand(0, 100) + 'vh';
              d.style.animationDuration = rand(3, 6) + 's';
              gFar.appendChild(d);
            }

          };
          if (btnRainLens) {
            btnRainLens.classList.toggle('on', rainLensOn());
            btnRainLens.addEventListener('click', () => {
              const on = !rainLensOn();
              store.set('bgm-rainlens', on ? '1' : '0');
              document.documentElement.classList.toggle('rainlens-on', on);
              btnRainLens.classList.toggle('on', on);
              buildRainLens();
              showToast(on ? '雨滴镜头已开启' : '雨滴镜头已关闭', 1400);
            });
          }
          if (rainLensOn()) {
            document.documentElement.classList.add('rainlens-on');
            buildRainLens();
          }

          /* ---------- 玻璃视差：动的是玻璃板（带雨滴那层），电脑=鼠标，手机=陀螺仪 ---------- */
          const setGlassShift = (nx, ny) => {
            const root = document.documentElement;
            root.style.setProperty('--glass-shift-x', (nx * 8).toFixed(1) + 'px');
            root.style.setProperty('--glass-shift-y', (ny * 6).toFixed(1) + 'px');
          };
          window.__setGlassShift = setGlassShift;
          if (window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
            let tTick = false;
            let gx = 0;
            let gy = 0;
            document.addEventListener('mousemove', (e) => {
              gx = (e.clientX / window.innerWidth) * 2 - 1;
              gy = (e.clientY / window.innerHeight) * 2 - 1;
              if (tTick) return;
              tTick = true;
              requestAnimationFrame(() => {
                tTick = false;
                const r = document.documentElement;
                if (r.classList.contains('rainlens-on') || r.classList.contains('glass')) setGlassShift(gx, gy);
              });
            });
            document.addEventListener('mouseleave', () => {
              const r = document.documentElement;
              if (r.classList.contains('rainlens-on') || r.classList.contains('glass')) setGlassShift(0, 0);
            });
          }

          let isNight = themeMode !== 'day';
          const themeIconFor = (mode) => (mode === 'day' ? 'sun' : mode === 'custom' ? 'palette' : 'moon');
          const themeLabelFor = (mode) => (mode === 'day' ? '白天模式' : mode === 'custom' ? '主题色' : '夜晚模式');
          btnTheme.addEventListener('click', () => {
            themeMode = themeMode === 'night' ? 'day' : themeMode === 'day' ? 'custom' : 'night';
            isNight = themeMode !== 'day';
            pulseThemeAnim();
            applyThemeForMode(themeMode);
            setIcon(btnTheme, themeIconFor(themeMode));
            btnTheme.setAttribute('aria-label', themeLabelFor(themeMode));
            store.set('bgm-theme', themeMode);
            syncIframeState();
            showToast(themeLabelFor(themeMode));
          });



          btnGlass.addEventListener('click', () => {
            const on = document.documentElement.classList.toggle('glass');
            btnGlass.classList.toggle('on', on);
            store.set('bgm-glass', on ? '1' : '0');
            syncIframeState();
            showToast(on ? '玻璃效果已开启' : '玻璃效果已关闭');
          });

          const savedGlass = store.get('bgm-glass');
          if (savedGlass !== null ? savedGlass === '1' : pickBool('glass_default', false)) {
            document.documentElement.classList.add('glass');
            btnGlass.classList.add('on');
          }

          /* ---------- 玻璃背景：多张图竖排成独立窗格，每张有自己的陀螺仪视差 ---------- */
          const glassTiles = document.getElementById('glass-tiles');
          if (glassTiles && !glassTiles.dataset.built) {
            glassTiles.dataset.built = '1';
            const buildTiles = () => {
              glassTiles.innerHTML = '';
              const tileH = Math.round(window.innerHeight * 0.4);
              const n = Math.ceil(window.innerHeight / tileH) + 2;
              for (let i = 0; i < n; i++) {
                const t = document.createElement('div');
                t.className = 'glass-tile';
                t.style.top = (i * tileH) + 'px';
                t.style.height = (tileH + 8) + 'px';   /* 微重叠不留缝 */
                t.style.setProperty('--tile-k', (1 + i * 0.05).toFixed(2));   /* 每张自己的视差系数 */
                glassTiles.appendChild(t);
              }
            };
            buildTiles();
            /* resize 节流：150ms 内合并重建，避免拖动窗口时疯狂重排 */
            let rt = 0;
            window.addEventListener('resize', () => {
              if (rt) return;
              rt = setTimeout(() => { rt = 0; buildTiles(); }, 150);
            });
          }

          /* 按默认主题把主题按钮图标摆正（夜/白/主题色三态） */
          setIcon(btnTheme, themeIconFor(themeMode));

          /* ---------- 工具栏按钮排布（Cookie 里拖动排序/隐藏；扳手固定最右） ---------- */
          const applyToolConfig = () => {
            const toolbar = document.getElementById('toolbar');
            const wrench = document.getElementById('btn-tools');
            if (!toolbar) return;
            const ids = ['btn-music-url', 'btn-music', 'btn-replay', 'btn-weather', 'btn-theme', 'btn-glass', 'btn-cookie', 'btn-statusbar', 'btn-lightning', 'btn-rainlens'];
            const order = String(data.tool_order || '').split(',').map((s) => s.trim()).filter(Boolean);
            const hidden = String(data.tool_hidden || '').split(',').map((s) => s.trim()).filter(Boolean);
            const map = {};
            ids.forEach((id) => { map[id] = document.getElementById(id); });
            ids.forEach((id) => { if (map[id]) map[id].style.display = hidden.indexOf(id) >= 0 ? 'none' : ''; });
            const items = order.map((id) => map[id]).filter(Boolean);
            ids.forEach((id) => { if (items.indexOf(map[id]) < 0 && map[id]) items.push(map[id]); });
            /* row-reverse：DOM 最前=视觉最右。扳手最前；其余按视觉从左到右逆序排 DOM */
            const dom = [wrench].concat(items.slice().reverse()).filter(Boolean);
            dom.forEach((el) => { if (el && toolbar) toolbar.appendChild(el); });
          };
          applyToolConfig();

          /* ---------- 与标签页 iframe 同步界面状态（主题/玻璃/配色） ---------- */
          const iframeState = () => {
            const cs = getComputedStyle(document.documentElement);
            const val = (name) => (cs.getPropertyValue(name) || '').trim();
            return {
              type: 'profile-state',
              theme: document.documentElement.classList.contains('day') ? 'day' : 'night',
              glass: document.documentElement.classList.contains('glass'),
              flag: document.documentElement.classList.contains('flag-mode'),
              palette: {
                bg: val('--color-bg'),
                text: val('--color-text'),
                textMuted: val('--color-text-muted'),
                border: val('--color-border'),
                accent: val('--color-accent'),
                skeleton: val('--color-skeleton'),
                hover: val('--color-hover-tint')
              }
            };
          };

          const syncIframeState = () => {
            const frame = document.getElementById('feed-frame');
            if (!frame || !frame.contentWindow) return;
            try { frame.contentWindow.postMessage(iframeState(), '*'); } catch (e) {  }
          };

          /* 子页面加载完会发 profile-state-request，这里回包 */
          window.addEventListener('message', (e) => {
            const d = e.data;
            if (d && d.type === 'profile-state-request' && e.source && e.source.postMessage) {
              try { e.source.postMessage(iframeState(), '*'); } catch (err) {  }
            }
          });

          const feedFrameEl = document.getElementById('feed-frame');
          if (feedFrameEl) feedFrameEl.addEventListener('load', syncIframeState);

          syncIframeState();

          /* ---------- 工具栏 6 个按钮的 tooltip（桌面悬停） ---------- */
      (() => {
        const fine = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
        if (!fine) return;
        document.querySelectorAll('.tool-btn').forEach((btn) => {
          btn.addEventListener('mouseenter', () => btn.classList.add('hover-tip'));
          btn.addEventListener('mouseleave', () => btn.classList.remove('hover-tip'));
        });
      })();

      /* ---------- Cookie 按钮：打开「用户默认设置」弹窗 ---------- */
      (() => {
        const btnCookie = document.getElementById('btn-cookie');
        const overlay = document.getElementById('cookie-modal');
        const fieldsBox = document.getElementById('cookie-fields');
        let clearBtn = null;
        const cancelBtn = document.getElementById('cookie-cancel');
        const confirmBtn = document.getElementById('cookie-confirm');
        const warning = document.getElementById('cookie-warning');
        if (!btnCookie || !overlay) return;
        let clearArmed = false;

        /* 锁定：上锁 = 保存当前状态快照，下次打开自动恢复；界面照常自由设置 */
        const lockBtn = document.getElementById('cookie-lock');
        const applyLockUI = () => {
          const locked = defaultsLocked();
          if (lockBtn) {
            const d = (SVG_DATA.ui && (locked ? SVG_DATA.ui.lockClosed : SVG_DATA.ui.lockOpen)) || '';
            const p = lockBtn.querySelector('path');
            if (p && d) p.setAttribute('d', d);
            lockBtn.setAttribute('aria-label', locked ? '已锁定（保存状态快照）' : '未锁定');
          }
        };
        if (lockBtn) lockBtn.addEventListener('click', () => {
          const locked = !defaultsLocked();
          if (locked) {
            /* 上锁：备份原默认 + 快照当前主界面所有状态，下次打开自动按它恢复 */
            try { localStorage.setItem('bgm-user-defaults-backup', localStorage.getItem('bgm-user-defaults') || '{}'); } catch (e) {  }
            const ud = readUserDefaults();
            const snap = ['bgm-theme', 'bgm-color-bg', 'bgm-color-text', 'bgm-color-accent', 'bgm-music-url',
              'music_state', 'weather_state', 'bgm-bio', 'bgm-socials', 'bgm-glass', 'bgm-statusbar', 'bgm-lightning', 'bgm-rainlens', 'bgm-feed-collapsed'];
            const root = document.documentElement;
            const infer = (k) => {
              const v = store.get(k);
              if (v !== null && v !== undefined && String(v) !== '') return String(v);
              if (k === 'bgm-theme') return root.classList.contains('day') ? 'day' : 'night';
              if (k === 'bgm-glass') return root.classList.contains('glass') ? '1' : '0';
              if (k === 'bgm-bio') {
                const el = document.getElementById('user-bio-wrap');
                return el && el.classList.contains('bio-expanded') ? '1' : '0';
              }
              if (k === 'bgm-socials') {
                const el = document.getElementById('social-links');
                return el && el.classList.contains('expanded') ? '1' : '0';
              }
              if (k === 'bgm-feed-collapsed') return root.classList.contains('feed-collapsed') ? '1' : '0';
              if (k === 'bgm-statusbar') {
                const el = document.getElementById('status-bar');
                return el && !el.hidden ? '1' : '0';
              }
              if (k === 'music_state') {
                const b = document.getElementById('bgm');
                return b && !b.paused ? 'playing' : 'paused';
              }
              if (k === 'weather_state') {
                const m = ['weather-rain', 'weather-snow', 'weather-emojiFull', 'weather-emoji', 'weather-bg-rain', 'weather-bg-snow']
                  .find((c) => root.classList.contains(c));
                return m ? m.replace('weather-', '') : 'none';
              }
              if (k === 'bgm-color-bg' || k === 'bgm-color-text' || k === 'bgm-color-accent') {
                const c = getComputedStyle(root).getPropertyValue(k === 'bgm-color-bg' ? '--color-bg' : k === 'bgm-color-text' ? '--color-text' : '--color-accent').trim();
                return /^#[0-9a-fA-F]{3,8}$/.test(c) ? c : '';
              }
              return '';
            };
            snap.forEach((k) => {
              const v = infer(k);
              if (v) ud[k] = v;
            });
            try { localStorage.setItem('bgm-user-defaults', JSON.stringify(ud)); } catch (e) {  }
            if (fieldsBox) {
              fieldsBox.querySelectorAll('.cookie-input').forEach((inp) => {
                const v = ud[inp.dataset.key];
                if (typeof v === 'string' && v.trim()) inp.value = v;
              });
            }
          } else {
            /* 解锁：恢复上锁前的那份用户默认 */
            try {
              const bak = localStorage.getItem('bgm-user-defaults-backup');
              if (bak) localStorage.setItem('bgm-user-defaults', bak);
              localStorage.removeItem('bgm-user-defaults-backup');
            } catch (e) {  }
          }
          try { localStorage.setItem('bgm-defaults-lock', locked ? '1' : '0'); } catch (e) {  }
          applyLockUI();
          showToast(locked ? '已保存当前状态并锁定' : '已解锁', 1400);
        });

        const closeModal = () => {
          if (overlay.hidden || overlay.classList.contains('closing')) return;
          overlay.classList.add('closing');
          setTimeout(() => {
            overlay.hidden = true;
            overlay.classList.remove('closing');
            document.documentElement.classList.remove('modal-open');
            clearArmed = false;
            if (clearBtn) clearBtn.textContent = '清除全部本地数据';
            if (warning) warning.hidden = true;
          }, 300);
        };

        const buildFields = () => {
          if (!fieldsBox || fieldsBox.dataset.built === '1') return;
          fieldsBox.dataset.built = '1';

          /* ===== 最上方：工具栏按钮排布（图标 chips：长按拖动 · 点击隐藏/恢复；上面有位置锁） ===== */
          const TOOL_IDS = ['btn-music-url', 'btn-music', 'btn-replay', 'btn-weather', 'btn-theme', 'btn-glass', 'btn-cookie', 'btn-statusbar', 'btn-lightning', 'btn-rainlens'];
          const TOOL_ICON = { 'btn-music-url': 'settings', 'btn-music': 'musicOn', 'btn-replay': 'replay', 'btn-weather': 'rain', 'btn-theme': 'moon', 'btn-glass': 'glass', 'btn-cookie': 'cookie', 'btn-statusbar': 'statusbar', 'btn-lightning': 'lightning', 'btn-rainlens': 'droplet' };
          const chipsBox = document.getElementById('tool-chips');
          const lockEl = document.getElementById('toolbar-lock');

          const setLockIcon = () => {
            if (!lockEl) return;
            const locked = (readUserDefaults().toolbar_lock || '1') === '1';
            const d = (SVG_DATA.ui && (locked ? SVG_DATA.ui.lockClosed : SVG_DATA.ui.lockOpen)) || '';
            const p = lockEl.querySelector('path');
            if (p && d) p.setAttribute('d', d);
            lockEl.setAttribute('aria-label', locked ? '位置已锁定（点击解锁）' : '位置未锁定（点击锁定）');
          };
          if (lockEl) lockEl.addEventListener('click', () => {
            const ud = readUserDefaults();
            const locked = (ud.toolbar_lock || '1') === '1';
            ud.toolbar_lock = locked ? '0' : '1';
            try { localStorage.setItem('bgm-user-defaults', JSON.stringify(ud)); } catch (e) {  }
            setLockIcon();
            showToast(locked ? '工具栏位置已解锁' : '工具栏位置已锁定', 1400);
          });

          /* Cookie 搜索框：按名称/键过滤设置项 */
          const searchInput = document.getElementById('cookie-search');
          if (searchInput) {
            searchInput.addEventListener('input', () => {
              const q = searchInput.value.trim().toLowerCase();
              fieldsBox.querySelectorAll('.cookie-field-row').forEach((row) => {
                const key = String(row.dataset.key || '').toLowerCase();
                const label = (row.querySelector('.cookie-field-label') ? row.querySelector('.cookie-field-label').textContent : '').toLowerCase();
                row.style.display = (!q || key.includes(q) || label.includes(q)) ? '' : 'none';
              });
              fieldsBox.querySelectorAll('.cookie-section').forEach((sec) => {
                let next = sec.nextElementSibling;
                let any = false;
                while (next && !next.classList.contains('cookie-section')) {
                  const rows = next.classList.contains('cookie-field-row') ? [next] : [...next.querySelectorAll('.cookie-field-row')];
                  if (rows.some((r) => r.style.display !== 'none')) any = true;
                  next = next.nextElementSibling;
                }
                sec.style.display = any ? '' : 'none';
              });
            });
          }

          let draggingChip = null;
          let chipHold = 0;
          let chipMoved = false;
          if (chipsBox) {
            chipsBox.addEventListener('pointerdown', (e) => {
              const chip = e.target.closest ? e.target.closest('.tool-chip') : null;
              if (!chip) return;
              if (chip.classList.contains('fixed')) return;   /* 扳手固定不可动 */
              chipMoved = false;
              chipHold = setTimeout(() => { draggingChip = chip; chip.classList.add('dragging'); try { chip.setPointerCapture(e.pointerId); } catch (err) {  } }, 350);
            });
            chipsBox.addEventListener('pointermove', (e) => {
              if (!draggingChip) return;
              chipMoved = true;
              if (e.cancelable) e.preventDefault();
              const el = document.elementFromPoint(e.clientX, e.clientY);
              const over = el && el.closest ? el.closest('.tool-chip') : null;
              if (over && over !== draggingChip && !over.classList.contains('fixed')) {
                const r = over.getBoundingClientRect();
                const mid = r.left + r.width / 2;
                if (e.clientX < mid) chipsBox.insertBefore(draggingChip, over);
                else chipsBox.insertBefore(draggingChip, over.nextSibling);
              }
            });
            const endDrag = (e) => {
              if (chipHold) clearTimeout(chipHold);
              const wasDragging = !!draggingChip;
              if (draggingChip) {
                draggingChip.classList.remove('dragging');
                draggingChip = null;
              }
              /* 没拖动的快速点击 = 切换显示/隐藏（扳手除外） */
              if (!wasDragging && !chipMoved) {
                const chip = e.target.closest ? e.target.closest('.tool-chip') : null;
                if (chip && !chip.classList.contains('fixed')) chip.classList.toggle('off');
              }
              chipMoved = false;
            };
            chipsBox.addEventListener('pointerup', endDrag);
            chipsBox.addEventListener('pointercancel', endDrag);
          }

          const buildChips = () => {
            if (!chipsBox) return;
            chipsBox.innerHTML = '';
            const ud = readUserDefaults();
            const order = String(ud.tool_order || '').split(',').filter(Boolean);
            const hidden = String(ud.tool_hidden || '').split(',').filter(Boolean);
            let list = order.filter((id) => TOOL_IDS.indexOf(id) >= 0);
            TOOL_IDS.forEach((id) => { if (list.indexOf(id) < 0) list.push(id); });
            list.forEach((id) => {
              const chip = document.createElement('div');
              chip.className = 'tool-chip' + (hidden.indexOf(id) >= 0 ? ' off' : '');
              chip.dataset.id = id;
              chip.title = id;
              const d = (SVG_DATA.ui && SVG_DATA.ui[TOOL_ICON[id]]) || '';
              /* 图标永远可见：SVG 拿不到时回落到首字母 */
              chip.innerHTML = d
                ? '<svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="' + d + '"/></svg>'
                : '<span class="chip-fallback">' + (id.charAt(4) || '?') + '</span>';
              chipsBox.appendChild(chip);
            });
            /* 扳手也显示在里面：固定不可拖、不可隐藏 */
            const fixChip = document.createElement('div');
            fixChip.className = 'tool-chip fixed';
            fixChip.dataset.id = 'btn-tools';
            fixChip.title = '扳手（固定）';
            const fd = (SVG_DATA.ui && SVG_DATA.ui.wrench) || '';
            fixChip.innerHTML = fd
              ? '<svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="' + fd + '"/></svg>'
              : '<span class="chip-fallback">🔧</span>';
            chipsBox.appendChild(fixChip);
            setLockIcon();
          };
          window.__buildToolChips = buildChips;
          window.__collectToolChips = () => {
            const chips = [...chipsBox.children].filter((c) => c.dataset.id !== 'btn-tools');   /* 扳手固定不计入 */
            return {
              order: chips.map((c) => c.dataset.id),
              hidden: chips.filter((c) => c.classList.contains('off')).map((c) => c.dataset.id)
            };
          };

          /* 日期/网址/主题/颜色/音乐/天气 优先排前面，打开就能看到 */
          const PRIORITY = ['birth_info', 'join_date', 'link_url', 'link_text', 'share_url', 'tab_base_url',
            'bgm-theme', 'bgm-color-bg', 'bgm-color-text', 'bgm-color-accent',
            'bgm-music-url', 'music_state', 'weather_state', 'weather_kind', 'weather_place',
            'bgm-bio', 'bgm-socials', 'bgm-glass'];
          const sorted = [...USER_DEFAULT_FIELDS].sort((a, b) => {
            const ia = PRIORITY.indexOf(a.k);
            const ib = PRIORITY.indexOf(b.k);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
          });
          sorted.forEach((f) => {
            if (f.internal) return;   /* 内部字段不渲染输入框 */
            const row = document.createElement('div');
            row.className = 'cookie-field-row';
            const lab = document.createElement('span');
            lab.className = 'cookie-field-label';
            lab.textContent = f.label;
            const inp = document.createElement('input');
            inp.className = 'cookie-input';
            inp.dataset.key = f.k;
            inp.type = f.type === 'number' ? 'number' : 'text';
            row.appendChild(lab);
            row.appendChild(inp);
            fieldsBox.appendChild(row);
          });

          /* 动态追加：所有社交媒体的名字与网址（social_name_<key> / social_url_<key>） */
          const socList = (typeof profileData !== 'undefined' && profileData && Array.isArray(profileData.socials)) ? profileData.socials : [];
          socList.forEach((s) => {
            if (!s || !s.key) return;
            const labelBase = '社交·' + (s.name || s.key);
            [['social_name_' + s.key, labelBase + '名字'], ['social_url_' + s.key, labelBase + '网址']].forEach(([k, lab]) => {
              const row = document.createElement('div');
              row.className = 'cookie-field-row';
              const labEl = document.createElement('span');
              labEl.className = 'cookie-field-label';
              labEl.textContent = lab;
              const inp = document.createElement('input');
              inp.className = 'cookie-input';
              inp.dataset.key = k;
              inp.type = 'text';
              row.appendChild(labEl);
              row.appendChild(inp);
              fieldsBox.appendChild(row);
            });
          });

          /* 最后一项：清除（红色，两步确认） */
          const clearRow = document.createElement('div');
          clearRow.className = 'cookie-field-row';
          const clearLab = document.createElement('span');
          clearLab.className = 'cookie-field-label';
          clearLab.textContent = '清除';
          const clearBtnEl = document.createElement('button');
          clearBtnEl.className = 'cookie-clear-inline';
          clearBtnEl.id = 'cookie-clear';
          clearBtnEl.type = 'button';
          clearBtnEl.textContent = '清除全部本地数据';
          clearRow.appendChild(clearLab);
          clearRow.appendChild(clearBtnEl);
          fieldsBox.appendChild(clearRow);

          clearBtn = clearBtnEl;
          clearBtn.addEventListener('click', () => {
            if (!clearArmed) {
              clearArmed = true;
              clearBtn.textContent = '再次点击确认清除';
              if (warning) warning.hidden = false;
              return;
            }
            try { localStorage.clear(); } catch (e) {  }
            try {
              document.cookie.split(';').forEach((c) => {
                document.cookie = c.replace(/^ +/, '').replace(/=.*/, '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/');
              });
            } catch (e) {  }
            location.reload();
          });
        };

        btnCookie.addEventListener('click', () => {
          buildFields();
          if (window.__buildToolChips) window.__buildToolChips();
          const ud = readUserDefaults();
          const master = (typeof profileData !== 'undefined' && profileData) ? profileData : {};
          fieldsBox.querySelectorAll('.cookie-input').forEach((inp) => {
            const k = inp.dataset.key;
            const f = USER_DEFAULT_FIELDS.find((x) => x.k === k);
            inp.value = typeof ud[k] === 'string' ? ud[k] : '';
            /* 运行时状态：占位符显示当前生效值（没有时用主默认文件的相关值） */
            if (f && f.runtime) {
              const cur = store.get(k);
              if (cur !== null && cur !== undefined && String(cur) !== '') {
                inp.placeholder = String(cur);
              } else if (k === 'bgm-theme') {
                inp.placeholder = String(master.theme_default || 'night');
              } else if (k === 'weather_state') {
                inp.placeholder = String(master.weather_default || 'bgRain');
              } else if (k === 'weather_kind') {
                inp.placeholder = 'rain';
              } else if (k === 'weather_place') {
                inp.placeholder = 'full';
              } else if (k === 'music_state') {
                inp.placeholder = 'playing';
              } else if (k === 'bgm-lightning') {
                inp.placeholder = '0';
              } else if (k.indexOf('gallery_img_') === 0) {
                const gi = parseInt(k.slice(12), 10) || 1;
                const defs = (profileData && Array.isArray(profileData.gallery)) ? profileData.gallery : [];
                inp.placeholder = '默认: ' + (defs[gi - 1] || '');
              } else if (k === 'gallery_count') {
                inp.placeholder = ((profileData && Array.isArray(profileData.gallery)) ? profileData.gallery.length : 4);
              } else if (k === 'bgm-music-url') {
                inp.placeholder = String(master.bgm_url || '');
              } else if (k === 'bgm-bio') {
                inp.placeholder = '1';
              } else if (k === 'bgm-socials' || k === 'bgm-glass') {
                inp.placeholder = '0';
              } else {
                inp.placeholder = '';
              }
            } else if (k.indexOf('gallery_img_') === 0) {
              const gi = parseInt(k.slice(12), 10) || 1;
              const defs = (profileData && Array.isArray(profileData.gallery)) ? profileData.gallery : [];
              inp.placeholder = '默认: ' + (defs[gi - 1] || '');
            } else if (k === 'gallery_count') {
              inp.placeholder = String((profileData && Array.isArray(profileData.gallery)) ? profileData.gallery.length : 4);
            } else if (k.indexOf('social_name_') === 0 || k.indexOf('social_url_') === 0) {
              /* 社交媒体字段：占位符显示 profile.json 里该项的名字/网址 */
              const sm2 = k.match(/^social_(name|url)_(.+)$/);
              let ph = '';
              if (sm2 && Array.isArray(master.socials)) {
                const it = master.socials.find((x) => x && x.key === sm2[2]);
                if (it) ph = String(sm2[1] === 'name' ? (it.name || '') : (it.url || ''));
              }
              inp.placeholder = ph;
            } else {
              /* 动画键在 data.animations（含 entrance 分组）里，占位符从那里取 */
              let ph = '';
              const am = master.animations && typeof master.animations === 'object' ? master.animations : {};
              const FLAT_ANIM = ['typewriter_ms_per_char', 'caret_blink_ms', 'veil_fade_ms', 'boot_fade_ms', 'boot_delay_ms',
                'toast_ms', 'pull_springback_ms', 'flag_banner_ms', 'flag_wave_ms'];
              if (FLAT_ANIM.indexOf(k) >= 0) {
                ph = (am[k] !== undefined && am[k] !== null) ? String(am[k]) : '';
              } else {
                const m2 = k.match(/^entrance_([a-z_]+)_(ms|delay)$/);
                if (m2 && am.entrance && am.entrance[m2[1]]) {
                  ph = String(am.entrance[m2[1]][m2[2] === 'ms' ? 'duration_ms' : 'delay_ms'] ?? '');
                } else {
                  ph = (master[k] !== undefined && master[k] !== null) ? String(master[k]) : '';
                }
              }
              inp.placeholder = ph;
            }
          });
          overlay.classList.add('dark');
          overlay.classList.remove('closing');
          overlay.hidden = false;
          document.documentElement.classList.add('modal-open');
          clearArmed = false;
          if (clearBtn) clearBtn.textContent = '清除全部本地数据';
          if (warning) warning.hidden = true;
          applyLockUI();
        });

        if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
        if (confirmBtn) confirmBtn.addEventListener('click', () => {
          const ud = {};
          /* 工具按钮排布（chips） */
          if (window.__collectToolChips) {
            const t = window.__collectToolChips();
            ud.tool_order = t.order.join(',');
            ud.tool_hidden = t.hidden.join(',');
          }
          fieldsBox.querySelectorAll('.cookie-input').forEach((inp) => {
            const v = inp.value.trim();
            if (v) ud[inp.dataset.key] = v;
          });
          try { localStorage.setItem('bgm-user-defaults', JSON.stringify(ud)); } catch (e) {  }
          location.reload();
        });

        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });
        /* 弹窗卡片内允许滚动（竖/横），卡片外才锁背景 */
        overlay.addEventListener('wheel', (e) => {
          if (e.target && e.target.closest && e.target.closest('.modal-card')) return;
          if (e.cancelable) e.preventDefault();
        }, { passive: false });
        overlay.addEventListener('touchmove', (e) => {
          if (e.target && e.target.closest && e.target.closest('.modal-card')) return;
          if (e.cancelable) e.preventDefault();
        }, { passive: false });
        document.addEventListener('keydown', (e) => {
          if (!overlay || overlay.hidden) return;
          if (e.key === 'Escape') closeModal();
        });
      })();

      /* ---------- 状态栏 ---------- */
      (() => {
        const btn = document.getElementById('btn-statusbar');
        const bar = document.getElementById('status-bar');
        if (!btn || !bar) return;

        const applyState = () => {
          const on = store.get('bgm-statusbar') === '1';
          bar.hidden = !on;
          btn.classList.toggle('on', on);
          document.documentElement.classList.toggle('statusbar-on', on);
        };
        btn.addEventListener('click', () => {
          const on = store.get('bgm-statusbar') !== '1';
          store.set('bgm-statusbar', on ? '1' : '0');
          applyState();
          showToast(on ? '状态栏已开启' : '状态栏已关闭', 1400);
        });
        applyState();

        /* 时钟：12 小时制（上午/下午） */
        const timeEl = document.getElementById('status-time');
        const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
        const tick = () => {
          if (!timeEl) return;
          const d = new Date();
          let h = d.getHours();
          const ap = h < 12 ? '上午' : '下午';
          h = h % 12;
          if (h === 0) h = 12;
          timeEl.textContent = h + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) + ' ' + ap;
        };
        tick();
        setInterval(tick, 1000);

        /* IP + 天气：wttr.in 最简单（天气/风速/地名）+ ipapi 取 IP */
        const rightEl = document.getElementById('status-right');
        let ipData = null;
        let weatherData = null;
        let placeName = '';
        const renderRight = () => {
          if (!rightEl) return;
          const parts = [];
          if (weatherData) {
            const desc = (weatherData.weatherDesc && weatherData.weatherDesc[0] && weatherData.weatherDesc[0].value) || '';
            const wind = typeof weatherData.windspeedKmph === 'number' ? weatherData.windspeedKmph + 'km/h' : '';
            const w = [desc, wind, placeName].filter((x) => x).join(' · ');
            if (w) parts.push(w);
          }
          if (ipData && ipData.ip) parts.push(ipData.ip);
          rightEl.textContent = parts.length ? parts.join(' · ') : 'IP --';
        };
        const loadInfo = () => {
          fetchJson('https://wttr.in/?format=j1', 8000).then((w) => {
            const cur = (w && Array.isArray(w.current_condition) && w.current_condition[0]) ? w.current_condition[0] : null;
            if (cur) {
              weatherData = cur;
              const area = (w && w.nearest_area && Array.isArray(w.nearest_area) && w.nearest_area[0]) ? w.nearest_area[0] : null;
              if (area && Array.isArray(area.areaName)) placeName = area.areaName[0].value || '';
            }
            renderRight();
          }).catch(() => renderRight());
          fetchJson('https://ipapi.co/json/', 8000).then((d) => {
            if (d && typeof d === 'object' && d.ip) {
              ipData = d;
              renderRight();
            }
          }).catch(() => renderRight());
        };
        loadInfo();

        /* 玻璃下：顶边与背景图顶边重合或在其下 → 完全透明 */
        const checkOverlap = () => {
          if (!document.documentElement.classList.contains('glass')) {
            bar.classList.remove('over-banner');
            return;
          }
          const banner = document.getElementById('profile-banner');
          if (!banner) return;
          const sb = bar.getBoundingClientRect();
          const bn = banner.getBoundingClientRect();
          bar.classList.toggle('over-banner', sb.top >= bn.top - 0.5);
        };
        window.addEventListener('scroll', rafThrottle(checkOverlap));
        checkOverlap();
      })();

      /* ---------- 长按用户名：底部弹层（设置备注名） ---------- */
      (() => {
        const nameEl = document.getElementById('display-name');
        const overlay = document.getElementById('sheet-overlay');
        const titleEl = document.getElementById('sheet-title');
        const input = document.getElementById('sheet-input');
        const cancelBtn = document.getElementById('sheet-cancel');
        const confirmBtn = document.getElementById('sheet-confirm');
        if (!nameEl || !overlay) return;
        let pressTimer = 0;
        let closeTimer = 0;
        let suppressClick = false;

        const openSheet = () => {
          suppressClick = true;
          if (closeTimer) clearTimeout(closeTimer);
          overlay.classList.remove('closing');
          const cur = nameEl.textContent || '这个名字';
          if (titleEl) titleEl.textContent = '为 ' + cur + ' 设置备注名';
          if (input) {
            input.value = readUserDefaults().remark_name || '';
          }
          overlay.hidden = false;
          document.documentElement.classList.add('modal-open');
          setTimeout(() => { if (input) { try { input.focus(); } catch (e) {  } } }, 60);
        };
        const closeSheet = () => {
          if (overlay.hidden || overlay.classList.contains('closing')) return;
          overlay.classList.add('closing');
          if (closeTimer) clearTimeout(closeTimer);
          closeTimer = setTimeout(() => {
            overlay.hidden = true;
            overlay.classList.remove('closing');
            document.documentElement.classList.remove('modal-open');
          }, 260);
        };

        nameEl.addEventListener('pointerdown', () => {
          if (pressTimer) clearTimeout(pressTimer);
          pressTimer = setTimeout(openSheet, 600);
        });
        ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => {
          nameEl.addEventListener(ev, () => { if (pressTimer) clearTimeout(pressTimer); });
        });
        /* 长按后松开产生的 click 不再触发名字的点击提示 */
        nameEl.addEventListener('click', (e) => {
          if (suppressClick) {
            suppressClick = false;
            e.stopPropagation();
          }
        }, true);

        if (cancelBtn) cancelBtn.addEventListener('click', closeSheet);
        if (confirmBtn) confirmBtn.addEventListener('click', () => {
          const v = input ? input.value.trim() : '';
          /* 备注名写进用户默认（Cookie），也实时更新名字旁的徽章 */
          const ud = readUserDefaults();
          ud.remark_name = v;
          try { localStorage.setItem('bgm-user-defaults', JSON.stringify(ud)); } catch (e) {  }
          const badge = document.getElementById('remark-badge');
          if (badge) {
            badge.textContent = v;
            badge.hidden = !v;
          }
          if (v) {
            showToast('备注名已保存：' + v, 1600);
          } else {
            showToast('备注名已清除', 1400);
          }
          closeSheet();
        });
        if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') confirmBtn.click(); });
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeSheet(); });
        document.addEventListener('keydown', (e) => {
          if (overlay.hidden) return;
          if (e.key === 'Escape') closeSheet();
        });
      })();

      /* ---------- 主页工具栏：解锁时长按拖动排序（点击仍是使用；扳手除外） ---------- */
      (() => {
        const toolbar = document.getElementById('toolbar');
        if (!toolbar) return;
        let holdTimer = 0;
        let dragEl = null;
        let moved = false;

        toolbar.addEventListener('pointerdown', (e) => {
          const btn = e.target.closest ? e.target.closest('.tool-btn') : null;
          if (!btn || btn.id === 'btn-tools') return;
          /* cookie 快照锁 或 位置锁 → 不许动 */
          if (defaultsLocked()) return;
          if ((readUserDefaults().toolbar_lock || '1') === '1') return;
          moved = false;
          holdTimer = setTimeout(() => {
            dragEl = btn;
            btn.classList.add('dragging');
            try { btn.setPointerCapture(e.pointerId); } catch (err) {  }
          }, 400);
        });
        toolbar.addEventListener('pointermove', (e) => {
          if (!dragEl) return;
          moved = true;
          const el = document.elementFromPoint(e.clientX, e.clientY);
          const over = el && el.closest ? el.closest('.tool-btn') : null;
          if (over && over !== dragEl && over.id !== 'btn-tools') {
            const r = over.getBoundingClientRect();
            const mid = r.left + r.width / 2;
            let after = over;
            if (e.clientX >= mid && over.nextSibling && over.nextSibling.id !== 'btn-tools') after = over.nextSibling;
            toolbar.insertBefore(dragEl, after);
          }
        });
        const endDrag = () => {
          if (holdTimer) clearTimeout(holdTimer);
          if (!dragEl) return;
          dragEl.classList.remove('dragging');
          if (moved) {
            /* DOM（含扳手最前）→ 视觉顺序（row-reverse 反转，去掉扳手） */
            const visual = [...toolbar.children].map((c) => c.id).filter((id) => id !== 'btn-tools').reverse();
            const ud = readUserDefaults();
            ud.tool_order = visual.join(',');
            try { localStorage.setItem('bgm-user-defaults', JSON.stringify(ud)); } catch (err) {  }
            showToast('工具顺序已保存', 1400);
          }
          dragEl = null;
          moved = false;
        };
        toolbar.addEventListener('pointerup', endDrag);
        toolbar.addEventListener('pointercancel', endDrag);
      })();

      /* ---------- 所有工具弹层（扳手按钮） ---------- */
      (() => {
        const btn = document.getElementById('btn-tools');
        const overlay = document.getElementById('tools-sheet-overlay');
        const grid = document.getElementById('tools-grid');
        if (!btn || !overlay || !grid) return;
        const ITEMS = [
          { id: 'btn-music-url', label: '工具设置', icon: 'settings' },
          { id: 'btn-music', label: '音乐', icon: 'musicOn' },
          { id: 'btn-replay', label: '重播', icon: 'replay' },
          { id: 'btn-weather', label: '天气', icon: 'rain' },
          { id: 'btn-theme', label: '主题', icon: 'moon' },
          { id: 'btn-glass', label: '玻璃', icon: 'glass' },
          { id: 'btn-cookie', label: 'Cookie', icon: 'cookie' },
          { id: 'btn-statusbar', label: '状态栏', icon: 'statusbar' },
          { id: 'btn-lightning', label: '闪电', icon: 'lightning' },
          { id: 'btn-rainlens', label: '雨滴镜头', icon: 'droplet' }
        ];
        const buildGrid = () => {
          if (grid.dataset.built === '1') return;
          grid.dataset.built = '1';
          ITEMS.forEach((it) => {
            const b = document.createElement('button');
            b.className = 'tool-item';
            b.type = 'button';
            const d = (SVG_DATA.ui && SVG_DATA.ui[it.icon]) || '';
            b.innerHTML = '<svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="' + d + '"/></svg><span>' + it.label + '</span>';
            b.addEventListener('click', () => {
              closeTools();
              const target = document.getElementById(it.id);
              if (target && target.style.display !== 'none') target.click();
            });
            grid.appendChild(b);
          });
        };
        btn.addEventListener('click', () => {
          buildGrid();
          overlay.classList.remove('closing');
          overlay.hidden = false;
        });
        const closeTools = () => {
          if (overlay.hidden || overlay.classList.contains('closing')) return;
          overlay.classList.add('closing');
          setTimeout(() => {
            overlay.hidden = true;
            overlay.classList.remove('closing');
          }, 260);
        };
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeTools(); });
        document.addEventListener('keydown', (e) => {
          if (overlay.hidden) return;
          if (e.key === 'Escape') closeTools();
        });
      })();

      /* ---------- 分享旁的三条杠按钮：更多选项底部弹层 ---------- */
      (() => {
        const dotsBtn = document.getElementById('dots-btn');
        const overlay = document.getElementById('more-sheet-overlay');
        if (!dotsBtn || !overlay) return;
        let closeTimer = 0;
        const close = () => {
          if (overlay.hidden || overlay.classList.contains('closing')) return;
          overlay.classList.add('closing');
          if (closeTimer) clearTimeout(closeTimer);
          closeTimer = setTimeout(() => {
            overlay.hidden = true;
            overlay.classList.remove('closing');
          }, 260);
        };
        dotsBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          showToast('三点已开启', 1400);
        });
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
        document.addEventListener('keydown', (e) => {
          if (overlay.hidden) return;
          if (e.key === 'Escape') close();
        });
      })();

      /* ---------- 入场动画：滚到可见时才播放 ---------- */
      (() => {
        const els = document.querySelectorAll('.anim-l, .anim-r');
        if (!els.length) return;
        if (!('IntersectionObserver' in window)) {
          els.forEach((el) => el.classList.add('play'));
          return;
        }
        const io = new IntersectionObserver((entries) => {
          entries.forEach((en) => {
            if (en.isIntersecting) {
              en.target.classList.add('play');
              io.unobserve(en.target);
            }
          });
        }, { threshold: 0.2 });
        els.forEach((el) => io.observe(el));
      })();

      /* ---------- 右侧抽屉（三 按钮） ---------- */      (() => {
        const btn = document.getElementById('side-menu-btn');
        const overlay = document.getElementById('drawer-overlay');
        const closeBtn = document.getElementById('drawer-close');
        const drawerEl = document.getElementById('drawer');
        const grip = document.getElementById('drawer-grip');
        if (!btn || !overlay) return;
        let closeTimer = 0;
        const applyWidth = (w) => {
          document.documentElement.style.setProperty('--drawer-w', Math.round(w) + 'px');
        };
        const closeDrawer = () => {
          if (overlay.hidden || overlay.classList.contains('closing')) return;
          overlay.classList.add('closing');
          if (closeTimer) clearTimeout(closeTimer);
          closeTimer = setTimeout(() => {
            overlay.hidden = true;
            overlay.classList.remove('closing');
          }, 320);
        };
        btn.addEventListener('click', () => {
          if (closeTimer) clearTimeout(closeTimer);
          overlay.classList.remove('closing');
          /* 宽度：有存储就用存储的，否则默认 = 整个界面宽度的 1/2 */
          const saved = store.get('drawer-width');
          if (saved) {
            const w = Number(saved);
            if (Number.isFinite(w)) applyWidth(Math.min(600, Math.max(160, w)));
          } else {
            const app = document.querySelector('.app-container');
            const appW = app ? app.getBoundingClientRect().width : 411;
            applyWidth(Math.min(320, Math.max(160, appW / 2)));
          }
          overlay.hidden = false;
        });
        if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeDrawer(); });
        document.addEventListener('keydown', (e) => {
          if (overlay.hidden) return;
          if (e.key === 'Escape') closeDrawer();
        });

        /* 左侧拖拽条：电脑鼠标 / 手机长按拖动都能调宽，松手存为默认 */
        if (grip && drawerEl) {
          let dragging = false;
          grip.addEventListener('pointerdown', (e) => {
            dragging = true;
            try { grip.setPointerCapture(e.pointerId); } catch (err) {  }
          });
          grip.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const w = Math.max(160, Math.min(innerWidth - 40, innerWidth - e.clientX));
            applyWidth(w);
          });
          const endDrag = () => {
            if (!dragging) return;
            dragging = false;
            const w = parseFloat(getComputedStyle(drawerEl).width) || 0;
            if (w > 0) store.set('drawer-width', String(Math.round(w)));
          };
          grip.addEventListener('pointerup', endDrag);
          grip.addEventListener('pointercancel', endDrag);
        }
      })();

      /* ---------- Cookie 导入 / 导出 ---------- */
      (() => {
        const exportBtn = document.getElementById('cookie-export');
        const importBtn = document.getElementById('cookie-import');
        const ioModal = document.getElementById('io-modal');
        const ioTitle = document.getElementById('io-modal-title');
        const ioBody = document.getElementById('io-modal-body');
        const ioCancel = document.getElementById('io-cancel');
        const ioConfirm = document.getElementById('io-confirm');
        if (!exportBtn || !importBtn || !ioModal) return;
        let currentFile = null;
        let ioMode = '';

        const closeIo = () => {
          if (ioModal.hidden || ioModal.classList.contains('closing')) return;
          ioModal.classList.add('closing');
          setTimeout(() => {
            ioModal.hidden = true;
            ioModal.classList.remove('closing');
            document.documentElement.classList.remove('modal-open');
            currentFile = null;
            ioBody.innerHTML = '';
          }, 300);
        };

        /* 导出：问文件名（不写后缀；空 = tfj-profile000）→ 下载 .json */
        exportBtn.addEventListener('click', () => {
          ioMode = 'export';
          ioTitle.textContent = '导出 Cookie';
          ioBody.innerHTML = '<div class="modal-color-row"><span class="modal-color-label">文件名</span>'
            + '<input class="cookie-input" id="io-filename" type="text" placeholder="tfj-profile000" autocomplete="off" /></div>';
          ioModal.classList.remove('closing');
          ioModal.hidden = false;
          document.documentElement.classList.add('modal-open');
          setTimeout(() => { const f = document.getElementById('io-filename'); if (f) { try { f.focus(); } catch (e) {  } } }, 30);
        });

        /* 导入：点击选择 / 电脑可拖入 */
        importBtn.addEventListener('click', () => {
          ioMode = 'import';
          ioTitle.textContent = '导入 Cookie';
          ioBody.innerHTML = '<div class="io-drop" id="io-drop">选择或者拖入文件</div>'
            + '<div class="modal-color-row"><span class="modal-color-label">已选</span>'
            + '<span id="io-file-name" style="flex:1;color:var(--color-text-muted);font-size:12px;">未选择</span></div>'
            + '<input type="file" id="io-file-input" accept=".json,application/json" style="display:none;" />';
          const drop = document.getElementById('io-drop');
          const fileInput = document.getElementById('io-file-input');
          const nameEl = document.getElementById('io-file-name');
          const takeFile = (f) => {
            if (!f) return;
            currentFile = f;
            if (nameEl) nameEl.textContent = f.name;
          };
          if (drop) {
            drop.addEventListener('click', () => { if (fileInput) fileInput.click(); });
            drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
            drop.addEventListener('dragleave', () => drop.classList.remove('over'));
            drop.addEventListener('drop', (e) => {
              e.preventDefault();
              drop.classList.remove('over');
              if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) takeFile(e.dataTransfer.files[0]);
            });
          }
          if (fileInput) fileInput.addEventListener('change', () => takeFile(fileInput.files && fileInput.files[0]));
          ioModal.classList.remove('closing');
          ioModal.hidden = false;
          document.documentElement.classList.add('modal-open');
        });

        if (ioCancel) ioCancel.addEventListener('click', closeIo);
        if (ioConfirm) ioConfirm.addEventListener('click', () => {
          if (ioMode === 'export') {
            const f = document.getElementById('io-filename');
            let name = (f ? f.value.trim() : '');
            if (!name) name = 'tfj-profile000';
            const payload = {
              app: 'tfj-profile',
              version: 1,
              kind: 'user-defaults',
              user_defaults: readUserDefaults(),
              drawer_width: store.get('drawer-width') || ''
            };
            try {
              const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
              const a = document.createElement('a');
              a.href = URL.createObjectURL(blob);
              a.download = name + '.json';
              document.body.appendChild(a);
              a.click();
              a.remove();
              showToast('已导出 ' + name + '.json', 1800);
            } catch (e) { showToast('导出失败', 1800); }
            closeIo();
            return;
          }
          /* 导入 */
          if (!currentFile) { showToast('请先选择文件', 1800); return; }
          if (!/\.json$/i.test(currentFile.name)) { showToast('格式无效', 2200); return; }
          const reader = new FileReader();
          reader.onload = () => {
            let obj = null;
            try { obj = JSON.parse(String(reader.result || '')); } catch (e) { obj = null; }
            if (!obj || typeof obj !== 'object' || !obj.user_defaults || typeof obj.user_defaults !== 'object') {
              showToast('内容无效', 2200);
              return;
            }
            try {
              localStorage.setItem('bgm-user-defaults', JSON.stringify(obj.user_defaults));
              if (obj.drawer_width && Number.isFinite(Number(obj.drawer_width))) store.set('drawer-width', String(Number(obj.drawer_width)));
            } catch (e) {  }
            showToast('导入成功', 1600);
            closeIo();
            setTimeout(() => location.reload(), 500);
          };
          reader.onerror = () => showToast('读取失败', 2200);
          reader.readAsText(currentFile);
        });

        ioModal.addEventListener('click', (e) => { if (e.target === ioModal) closeIo(); });
        document.addEventListener('keydown', (e) => {
          if (!ioModal || ioModal.hidden) return;
          if (e.key === 'Escape') closeIo();
        });
      })();

      /* ---------- 头像悬停问候（电脑）：只有头像圆触发，国旗上不触发，国旗模式不触发 ---------- */
      (() => {
        const av = document.getElementById('profile-avatar');
        if (!av) return;
        const fine = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
        if (!fine) return;
        const greet = (h) => {
          if (h >= 5 && h < 7) return '清晨好';
          if (h >= 7 && h < 9) return '早上好';
          if (h >= 9 && h < 12) return '上午好';
          if (h >= 12 && h < 14) return '中午好';
          if (h >= 14 && h < 18) return '下午好';
          if (h >= 18 && h < 19) return '傍晚好';
          if (h >= 19 && h < 23) return '晚上好';
          if (h >= 23 || h < 1) return '深夜了';
          if (h >= 1 && h < 3) return '午夜了';
          return '熬穿了';
        };
        const flagEl = av.querySelector('.avatar-flag');
        av.addEventListener('mouseenter', (e) => {
          /* 国旗模式下不弹；鼠标落在国旗上也不算 */
          if (document.documentElement.classList.contains('flag-mode')) return;
          if (e.target && e.target.closest && e.target.closest('.avatar-flag')) return;
          const g = document.getElementById('avatar-greet');
          if (g) {
            g.textContent = greet(new Date().getHours());
            g.hidden = false;
          }
          av.classList.add('hover-tip');
        });
        av.addEventListener('mouseleave', () => av.classList.remove('hover-tip'));
        if (flagEl) flagEl.addEventListener('mouseenter', () => av.classList.remove('hover-tip'));
        /* 点击国旗（双击进国旗模式）也收起气泡 */
        if (flagEl) flagEl.addEventListener('click', () => av.classList.remove('hover-tip'));
      })();

      /* ---------- 蓝鸟提示：手机点击显示，稍后渐变消失 ---------- */
      (() => {
        const bird = document.querySelector('.name-bird');
        if (!bird) return;
        let timer = 0;
        bird.addEventListener('click', (e) => {
          e.stopPropagation();
          bird.classList.add('tap-tip');
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => bird.classList.remove('tap-tip'), 1200);
        });
        /* 桌面鼠标：悬停显示、移开 1.5 秒渐变消失（用 class 而不是 :hover，触屏不会粘住） */
        const finePointer = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
        if (finePointer) {
          bird.addEventListener('mouseenter', () => bird.classList.add('hover-tip'));
          bird.addEventListener('mouseleave', () => bird.classList.remove('hover-tip'));
        }
      })();

      /* ---------- 防复制：禁止选中/长按菜单/拖拽（输入框除外） ---------- */
      document.addEventListener('selectstart', (e) => {
        if (!(e.target && e.target.closest && e.target.closest('input, textarea'))) {
          if (e.preventDefault) e.preventDefault();
        }
      });
      document.addEventListener('contextmenu', (e) => {
        if (!(e.target && e.target.closest && e.target.closest('input, textarea'))) {
          if (e.preventDefault) e.preventDefault();
        }
      });
      document.addEventListener('dragstart', (e) => {
        if (!(e.target && e.target.closest && e.target.closest('input, textarea'))) {
          if (e.preventDefault) e.preventDefault();
        }
      });

      /* 页面藏到后台时显式停掉粒子循环，回前台再续（省电） */
          document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
              if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
            } else if (kindOf() !== 'none' && !rafId && !flagLocked) {
              rafId = requestAnimationFrame(drawWeather);
            }
          });

          stopWeatherForLeave = () => {
            if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
            particles = [];
            clearAll();
            document.documentElement.classList.remove(
              'weather-rain', 'weather-snow', 'weather-emoji', 'weather-emojiFull', 'weather-bg-rain', 'weather-bg-snow'
            );
          };

          pauseBgmForLeave = () => {
            const b = document.getElementById('bgm');
            if (b && !b.paused) b.pause();
          };

          btnWeather.classList.add('on');
          setIcon(btnWeather, WEATHER_ICON[weatherMode] || weatherMode);
          document.documentElement.style.setProperty('--glass-image', `url('${safeCssUrl(data.background_image_url) || './profilebg.png'}')`);
          startWeather();

          /* ---------- 图片预加载（低清先上、高清后补）---------- */
          /* 带超时的图片预加载：10 秒连响应都没有才判死（慢但活着的通道不误杀），
             全程硬上限 90 秒兜底。 */
          const preloadImage = (url, ms) => new Promise((resolve) => {
            if (!url) { resolve(null); return; }
            const im = new Image();
            let done = false;
            let started = false;
            const timers = [];
            const finish = (ok) => {
              if (done) return;
              done = true;
              timers.forEach(clearTimeout);
              resolve(ok ? im : null);
            };
            timers.push(setTimeout(() => { if (!started) finish(false); }, 10000));
            timers.push(setTimeout(() => finish(false), ms || 90000));
            im.addEventListener('loadstart', () => { started = true; });
            im.addEventListener('progress', () => { started = true; });
            /* 图床对不存在的文件会返回占位图：用真实尺寸过滤掉 1x1 这类假图 */
            im.onload = () => finish(im.naturalWidth > 1 && im.naturalHeight > 1);
            im.onerror = () => finish(false);
            im.src = url;
          });

          /* 图片加速通道（和音乐同一套路）：
             GitHub 文件 → jsDelivr → ghfast → gcore → testingcf → jsmirror → 原站 → 聚合图床兜底。
             profile.json 里写 image_channels 数组可完全接管这个顺序。 */
          const buildImageChannels = (direct, fallback, memKey) => {
            const list = Array.isArray(data.image_channels) && data.image_channels.length
              ? data.image_channels.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim())).map((u) => u.trim())
              : (() => {
                  const out = [];
                  const m = (direct || '').match(/^https?:\/\/([^.]+)\.github\.io\/(.+)$/i);
                  if (m) {
                    const repo = m[1] + '/' + m[1] + '.github.io';
                    out.push('https://cdn.jsdelivr.net/gh/' + repo + '@main/' + m[2]);
                    out.push('https://ghfast.top/https://raw.githubusercontent.com/' + repo + '/main/' + m[2]);
                    out.push('https://gcore.jsdelivr.net/gh/' + repo + '@main/' + m[2]);
                    out.push('https://testingcf.jsdelivr.net/gh/' + repo + '@main/' + m[2]);
                    out.push('https://cdn.jsdmirror.com/gh/' + repo + '@main/' + m[2]);
                  }
                  if (direct && out.indexOf(direct) === -1) out.push(direct);
                  return out;
                })();
            if (fallback && list.indexOf(fallback) === -1) list.push(fallback);
            try {
              const saved = localStorage.getItem(memKey);
              const k = saved ? list.indexOf(saved) : -1;
              if (k > 0) { list.splice(k, 1); list.unshift(saved); }
            } catch (e) {  }
            return list;
          };

          /* 一个槽位：先上本地低清占位；然后「第一加速通道」与「聚合图床」并行赛跑，
             谁先加载完就用谁（加速先到优先）；都失败再依次试剩余加速通道；成功后记住通道。 */
          const loadImageSlot = async (memKey, lowUrl, directUrl, fallbackUrl, applyLow, applyWin) => {
            const low = await preloadImage(lowUrl, 6000);
            if (low) applyLow(lowUrl);

            const channels = buildImageChannels(directUrl, fallbackUrl, memKey);
            let settled = false;
            const win = (im, url) => {
              if (settled || !im) return;
              settled = true;
              applyWin(im, url);
              /* 只记忆加速通道；图床兜底不记忆，下次访问重新赛跑、有机会再抢回加速 */
              if (url !== fallbackUrl) {
                try { localStorage.setItem(memKey, url); } catch (e) {  }
              }
            };

            const accel = channels.filter((u) => u !== fallbackUrl);
            const raceList = [accel[0], fallbackUrl].filter(Boolean);
            await Promise.all(raceList.map((u) => preloadImage(u, 90000).then((im) => { if (im) win(im, u); })));

            if (!settled) {
              for (const url of accel) {
                if (settled) break;
                const im = await preloadImage(url, 90000);
                if (im) win(im, url);
              }
            }
          };

          const loadPictures = async () => {
            const bannerEl = document.getElementById('profile-banner');
            const avatarEl = document.getElementById('profile-avatar');

            /* 图片到位后淡出遮挡层 */
          const hideVeil = (id) => {
            const v = document.getElementById(id);
            if (v && !v.classList.contains('gone')) v.classList.add('gone');
          };

          /* 背景图 */
            loadImageSlot(
              'img-bg-channel',
              safeCssUrl(data.background_low_url),
              safeCssUrl(data.background_image_url),
              safeCssUrl(data.background_fallback_url),
              (u) => { if (bannerEl) bannerEl.style.backgroundImage = `url('${u}')`; hideVeil('banner-veil'); },
              (im, u) => {
                const apply = () => {
                  if (!bannerEl) return;
                  bannerEl.style.setProperty('--banner-src', `url('${u}')`);
                  bannerEl.classList.add('has-remote');
                  document.documentElement.style.setProperty('--glass-image', `url('${u}')`);
                  hideVeil('banner-veil');
                };
                if (im && im.decode) im.decode().then(apply).catch(apply); else apply();
              }
            );

            /* 头像 */
            loadImageSlot(
              'img-av-channel',
              safeCssUrl(data.avatar_low_url),
              safeCssUrl(data.avatar_image_url),
              safeCssUrl(data.avatar_fallback_url),
              (u) => { if (avatarEl) avatarEl.style.backgroundImage = `url('${u}')`; },
              (im, u) => {
                const apply = () => {
                  if (!avatarEl) return;
                  avatarEl.style.setProperty('--avatar-src', `url('${u}')`);
                  avatarEl.classList.add('has-remote');
                  hideVeil('avatar-veil');
                };
                if (im && im.decode) im.decode().then(apply).catch(apply); else apply();
              }
            );

            /* 底部板块：两行（第一行 图+字 / 第二行 字+图），文字与地址都在 profile.json 里改 */
            const panelTitle1 = document.getElementById('panel-title1');
            const panelTitle2 = document.getElementById('panel-title2');
            const panelBody1 = document.getElementById('panel-body1');
            const panelBody2 = document.getElementById('panel-body2');
            if (panelTitle1) panelTitle1.textContent = typeof data.panel_row1_text === 'string' && data.panel_row1_text.trim() ? data.panel_row1_text : '你被骗了,这里空空如也';
            if (panelTitle2) panelTitle2.textContent = typeof data.panel_row2_text === 'string' && data.panel_row2_text.trim() ? data.panel_row2_text : '你被骗了,这里空空如也';
            if (panelBody1) panelBody1.textContent = typeof data.panel_row1_body === 'string' ? data.panel_row1_body : '这里暂时没有正文内容，先把标题挂上去撑撑场面。';
            if (panelBody2) panelBody2.textContent = typeof data.panel_row2_body === 'string' ? data.panel_row2_body : '这一行也一样，正文还在路上，空空如也。';

            /* 把每个字拆成独立个体（整句文字不拆，单字包装） */
            const charWrap = (el) => {
              if (!el) return;
              const s = el.textContent;
              el.textContent = '';
              [...s].forEach((c) => {
                const sp = document.createElement('span');
                sp.className = 'char';
                sp.textContent = c === ' ' ? '\u00A0' : c;
                el.appendChild(sp);
              });
            };
            [panelTitle1, panelTitle2, panelBody1, panelBody2].forEach(charWrap);

            const makePanelMedia = (boxId, url, fallback, memKey) => {
              const box = document.getElementById(boxId);
              if (!box) return;
              if (!url) { box.style.display = 'none'; return; }
              const isVideo = /\.(mp4|webm|m4v)(\?|#|$)/i.test(String(url));
              if (isVideo) {
                /* 视频：GitHub 上的话同样走多通道，失败换下一个 */
                const list = buildImageChannels(safeCssUrl(url), safeCssUrl(fallback), memKey);
                const tryV = (i) => {
                  if (i >= list.length) return;
                  const v = document.createElement('video');
                  v.src = list[i];
                  v.autoplay = true; v.muted = true; v.loop = true; v.playsInline = true;
                  v.addEventListener('error', () => { v.remove(); tryV(i + 1); });
                  box.appendChild(v);
                };
                tryV(0);
                return;
              }
              /* 图片/GIF：GitHub 多通道加速，其他网址直接加载 */
              loadImageSlot(
                memKey,
                '',
                safeCssUrl(url),
                safeCssUrl(fallback),
                null,
                (im, u) => {
                  if (!box) return;
                  const el = document.createElement('img');
                  el.src = u;
                  el.alt = '';
                  el.referrerPolicy = 'no-referrer';
                  box.appendChild(el);
                }
              );
            };
            makePanelMedia('panel-media1', data.panel_image_url, data.panel_image_fallback, 'img-panel-channel');
            makePanelMedia('panel-media2', data.panel_row2_image_url, data.panel_row2_image_fallback, 'img-panel2-channel');

            /* 两张动图 3D 面朝鼠标（桌面）；手机由 CSS 轻微摆动 */
            /* 每个字、每张图都是独立个体面朝鼠标；手机只有图片摆、文字不动 */
            const fineTilt = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
            if (fineTilt) {
              let tiltTick = false;
              let lastTilt = { x: 0, y: 0 };
              const applyTilt = () => {
                document.querySelectorAll('.panel-media img, .panel-media video, .panel-copy .char').forEach((el) => {
                  const r = el.getBoundingClientRect();
                  /* 看不见的字/图不跟着转 */
                  if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) return;
                  const cx = r.left + r.width / 2;
                  const cy = r.top + r.height / 2;
                  const dx = lastTilt.x - cx;
                  const dy = lastTilt.y - cy;
                  /* 按鼠标方向全角度朝向（atan2），鼠标越远转得越侧，直到看向它 */
                  const P = 400;
                  const ry = Math.atan2(dx, P) * 180 / Math.PI;
                  const rx = -Math.atan2(dy, P) * 180 / Math.PI;
                  el.style.transform = 'perspective(500px) rotateY(' + ry.toFixed(2) + 'deg) rotateX(' + rx.toFixed(2) + 'deg)';
                });
              };
              document.addEventListener('mousemove', (e) => {
                lastTilt.x = e.clientX;
                lastTilt.y = e.clientY;
                if (tiltTick) return;
                tiltTick = true;
                requestAnimationFrame(() => { tiltTick = false; applyTilt(); });
              });
              window.addEventListener('scroll', () => {
                if (tiltTick) return;
                tiltTick = true;
                requestAnimationFrame(() => { tiltTick = false; applyTilt(); });
              }, { passive: true });
              document.addEventListener('mouseleave', () => {
                document.querySelectorAll('.panel-media img, .panel-media video, .panel-copy .char').forEach((el) => { el.style.transform = ''; });
              });
            }

            /* 手机：跟着手机偏转角（重力传感器）转，所有字和图一起偏 */
            const coarseTilt = window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches;
            if (coarseTilt) {
              let lastBeta = 0;
              let lastGamma = 0;
              let oTick = false;
              const applyOrient = () => {
                document.querySelectorAll('.panel-media img, .panel-media video, .panel-copy .char').forEach((el) => {
                  const r = el.getBoundingClientRect();
                  if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) return;
                  const ry = Math.max(-35, Math.min(35, lastGamma * 0.8));
                  const rx = Math.max(-35, Math.min(35, (lastBeta - 45) * 0.8));
                  el.style.transform = 'perspective(500px) rotateY(' + ry.toFixed(2) + 'deg) rotateX(' + rx.toFixed(2) + 'deg)';
                });
              };
              const onOrient = (e) => {
                lastBeta = typeof e.beta === 'number' ? e.beta : 0;
                lastGamma = typeof e.gamma === 'number' ? e.gamma : 0;
                document.documentElement.classList.add('orient-tilt');
                /* 重力方向：手机倾斜时，雨滴朝低处漂、整体斜向重力的方向 */
                const gx = Math.max(-1, Math.min(1, lastGamma / 45));
                const root = document.documentElement;
                root.style.setProperty('--grav-drift', (gx * 22).toFixed(1) + 'vw');
                root.style.setProperty('--grav-skew', (gx * 6).toFixed(1) + 'deg');
                /* 雨滴玻璃视差：移动玻璃板（界面不动）；玻璃效果模式同样跟随 */
                if ((root.classList.contains('rainlens-on') || root.classList.contains('glass')) && window.__setGlassShift) {
                  window.__setGlassShift(gx, (lastBeta - 45) / 45);
                }
                /* 图片展示区：选择卡片始终跟陀螺仪轻微偏转（仅在视口内） */
                const gSec = document.getElementById('gallery-section');
                if (gSec && !gSec.hidden && window.__galVisible !== false) {
                  root.style.setProperty('--gal-x', gx.toFixed(3));
                  root.style.setProperty('--gal-y', Math.max(-1, Math.min(1, (lastBeta - 45) / 45)).toFixed(3));
                }
                if (oTick) return;
                oTick = true;
                requestAnimationFrame(() => { oTick = false; applyOrient(); });
              };
              const tryListen = () => {
                if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') {
                  DeviceOrientationEvent.requestPermission()
                    .then((s) => { if (s === 'granted') window.addEventListener('deviceorientation', onOrient); })
                    .catch(() => { });
                } else {
                  window.addEventListener('deviceorientation', onOrient);
                }
              };
              /* iOS 要用户手势才能申请传感器权限：第一次点/摸页面时申请 */
              const askOnce = () => {
                tryListen();
                document.removeEventListener('click', askOnce);
                document.removeEventListener('touchstart', askOnce);
              };
              document.addEventListener('click', askOnce);
              document.addEventListener('touchstart', askOnce, { passive: true });
            }
          };

          loadPictures();
        })
        .catch(error => {
          console.error('Error loading profile.json:', error);
          document.documentElement.classList.remove('anim-pending');
          document.getElementById('display-name').textContent = '数据加载失败';
        });

      /* ---------- 启动遮罩 + 从 bfcache 返回时的状态恢复 ---------- */
      const playBoot = () => {
        const veil = document.getElementById('boot-veil');
        if (!veil) return;
        veil.style.animation = 'none';
        void veil.offsetWidth;
        veil.style.animation = '';
      };

      const restorePage = () => {
        const root = document.documentElement;
        root.classList.remove('leaving', 'flag-mode', 'red-theme', 'glass');
        const bw = document.querySelector('.profile-banner-wrap');
        if (bw) bw.style.height = '';
        const sec = document.querySelector('.profile-section');
        if (sec) sec.classList.remove('flag-open');
        const overlay = document.getElementById('flag-overlay');
        if (overlay) { overlay.classList.remove('on'); overlay.style.opacity = '0'; }
        const wave = document.getElementById('flag-wave');
        if (wave) wave.classList.remove('on');
        const hint = document.getElementById('pull-hint');
        if (hint) hint.style.opacity = '0';
        const banner = document.getElementById('profile-banner');
        if (banner) {
          banner.style.filter = 'blur(0px)';
          banner.style.setProperty('--pull-scale', '1');
        }
        flagLocked = false;
        leaving = false;
        flagTapCount = 0;
        setWheelLock(false);
        applyOrientationGuard();
      };

      window.addEventListener('pageshow', (e) => {
        if (!e.persisted) return;
        restorePage();
        playBoot();
      });

      playBoot();

      /* ---------- 重力倾斜（仅手机，静下来就停帧）---------- */
      const TILT_MAX_X = 14;
      const TILT_MAX_Y = 14;
      let tiltRawX = 0, tiltRawY = 0;
      let tiltTargetX = 0, tiltTargetY = 0;
      let tiltCurX = 0, tiltCurY = 0;
      let tiltVelX = 0, tiltVelY = 0;
      let tiltRaf = null;
      let tiltOn = false;
      let tiltLastTime = 0;
      let tiltSetX = 0, tiltSetY = 0;
      const tiltBanner = document.getElementById('profile-banner');

      const TILT_STIFF = 0.05;
      const TILT_DAMP = 0.78;

      const easeTilt = (v) => Math.sin(Math.max(-1, Math.min(1, v)) * Math.PI / 2);

      const tiltLoop = (now) => {
        const t = typeof now === 'number' ? now : performance.now();
        const dt = tiltLastTime ? Math.min(48, t - tiltLastTime) : 16.67;
        tiltLastTime = t;
        const step = Math.max(0.25, Math.min(3, dt / 16.67));
        const decay = Math.pow(TILT_DAMP, step);

        const maxStep = 0.045 * step;
        const dxRaw = tiltRawX - tiltTargetX;
        const dyRaw = tiltRawY - tiltTargetY;
        tiltTargetX += Math.max(-maxStep, Math.min(maxStep, dxRaw));
        tiltTargetY += Math.max(-maxStep, Math.min(maxStep, dyRaw));

        tiltVelX = (tiltVelX + (tiltTargetX - tiltCurX) * TILT_STIFF) * decay;
        tiltVelY = (tiltVelY + (tiltTargetY - tiltCurY) * TILT_STIFF) * decay;
        tiltCurX += tiltVelX * step;
        tiltCurY += tiltVelY * step;

        const settledX = Math.abs(tiltVelX) < 0.0004 && Math.abs(tiltTargetX - tiltCurX) < 0.0004;
        const settledY = Math.abs(tiltVelY) < 0.0004 && Math.abs(tiltTargetY - tiltCurY) < 0.0004;
        if (settledX) {
          tiltVelX = 0;
          tiltCurX = tiltTargetX;
        }
        if (settledY) {
          tiltVelY = 0;
          tiltCurY = tiltTargetY;
        }

        const nx = easeTilt(tiltCurX) * TILT_MAX_X;
        const ny = easeTilt(tiltCurY) * TILT_MAX_Y;
        const bannerEl = tiltBanner;   /* 缓存引用，避免每帧查 DOM */
        if (bannerEl) {
          if (Math.abs(nx - tiltSetX) > 0.05) {
            bannerEl.style.setProperty('--tilt-x', nx.toFixed(2) + 'px');
            tiltSetX = nx;
          }
          if (Math.abs(ny - tiltSetY) > 0.05) {
            bannerEl.style.setProperty('--tilt-y', ny.toFixed(2) + 'px');
            tiltSetY = ny;
          }
        }

        /* 完全静下来就停掉这一帧循环，等下一次重力感应数据再启动，避免手机上空转 60fps */
        const idle = settledX && settledY
          && Math.abs(tiltRawX - tiltTargetX) < 0.002
          && Math.abs(tiltRawY - tiltTargetY) < 0.002;
        if (idle) {
          tiltRaf = null;
          tiltLastTime = 0;
          return;
        }
        tiltRaf = requestAnimationFrame(tiltLoop);
      };

      const onOrient = (e) => {
        const gamma = typeof e.gamma === 'number' ? e.gamma : 0;
        const beta = typeof e.beta === 'number' ? e.beta : 90;
        tiltRawX = Math.max(-1, Math.min(1, -gamma / 30));
        tiltRawY = Math.max(-1, Math.min(1, (beta - 90) / 45));
        if (tiltOn && !tiltRaf && !document.hidden) {
          tiltLastTime = 0;
          tiltRaf = requestAnimationFrame(tiltLoop);
        }
      };

      const enableTilt = () => {
        if (tiltOn) return;
        const start = () => {
          if (tiltOn) return;
          tiltOn = true;
          window.addEventListener('deviceorientation', onOrient, true);
          if (!tiltRaf) tiltRaf = requestAnimationFrame(tiltLoop);
        };
        if (typeof DeviceOrientationEvent !== 'undefined'
            && typeof DeviceOrientationEvent.requestPermission === 'function') {
          DeviceOrientationEvent.requestPermission().then((res) => {
            if (res === 'granted') start();
          }).catch(() => {});
        } else {
          start();
        }
      };

      document.addEventListener('touchstart', enableTilt, { once: true, passive: true });
      document.addEventListener('click', enableTilt, { once: true });

      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          if (tiltRaf) { cancelAnimationFrame(tiltRaf); tiltRaf = null; }
        } else if (tiltOn && !tiltRaf) {
          tiltRaf = requestAnimationFrame(tiltLoop);
        }
      });

      /* ---------- 鼠标倾斜（桌面）：把陀螺仪效果绑到鼠标位置，幅度与陀螺仪一致 ---------- */
      (() => {
        const finePointer = window.matchMedia
          && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!finePointer || reduced) return;

        let tgtX = 0, tgtY = 0;
        let curX = 0, curY = 0;
        let raf = null;

        const tick = () => {
          curX += (tgtX - curX) * 0.06;
          curY += (tgtY - curY) * 0.06;
          const idle = Math.abs(tgtX - curX) < 0.001 && Math.abs(tgtY - curY) < 0.001;
          if (idle) { curX = tgtX; curY = tgtY; }
          const el = tiltBanner;
          if (el) {
            el.style.setProperty('--tilt-x', (Math.sin(curX * Math.PI / 2) * TILT_MAX_X).toFixed(2) + 'px');
            el.style.setProperty('--tilt-y', (Math.sin(curY * Math.PI / 2) * TILT_MAX_Y).toFixed(2) + 'px');
          }
          raf = idle ? null : requestAnimationFrame(tick);
        };

        document.addEventListener('mousemove', (e) => {
          const w = window.innerWidth || 1;
          const h = window.innerHeight || 1;
          tgtX = Math.max(-1, Math.min(1, (e.clientX / w) * 2 - 1));
          tgtY = Math.max(-1, Math.min(1, (e.clientY / h) * 2 - 1));
          if (!raf) raf = requestAnimationFrame(tick);
        }, { passive: true });

        window.addEventListener('blur', () => { if (raf) { cancelAnimationFrame(raf); raf = null; } });
      })();

      /* ============ 下拉栅栏：触摸（整页）与鼠标（横幅 + 资料头）共用同一套逻辑 ============ */
      const bannerWrap = document.querySelector('.profile-banner-wrap');
      const banner = document.getElementById('profile-banner');
      const pullHint = document.getElementById('pull-hint');

      const baseHeight = 160;
      const maxHeight = 320;
      const PULL_SPAN = (maxHeight - baseHeight) * 2.2;

      let startY = 0;
      let isPulling = false;
      let pullSource = 'touch';
      let mousePending = null;

      const getScrollTop = () => window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;

      /* 鼠标从哪里按下算「下拉」：横幅 + 资料头；这些区域里的按钮/链接不参与，避免抢点击 */
      const PULL_ZONE_SEL = '.profile-banner-wrap, .profile-section';
      const PULL_BLOCK_SEL = 'button, a, input, textarea, select, label, .toolbar, .tabs, .feed, .social-links, .action-buttons, .btn-outline';
      const MOUSE_PULL_THRESHOLD = 6;

      const canStartPull = () => !flagLocked
        && !document.documentElement.classList.contains('force-portrait')
        && getScrollTop() <= 0;

      const setPullHint = (progress) => {
        if (!pullHint) return;
        pullHint.style.opacity = Math.max(0, Math.min(1, progress)).toFixed(3);
        pullHint.textContent = progress >= 0.97 ? pickText('pull_hint_ready', '松手跳转') : pickText('pull_hint_pull', '拉动跳转');
      };

      function resetBanner() {
        if (pullHint) pullHint.style.opacity = '0';
        bannerWrap.style.height = baseHeight + 'px';
        banner.style.filter = 'blur(0px)';
        banner.style.setProperty('--pull-scale', '1');
      }

      const pullBegin = (y, source) => {
        if (isPulling || !canStartPull()) return false;
        startY = y;
        isPulling = true;
        pullSource = source;
        bannerWrap.style.transition = 'none';
        banner.style.transition = 'none';
        return true;
      };

      const pullMove = (y) => {
        if (!isPulling) return false;
        const deltaY = y - startY;
        if (deltaY <= 0) {
          isPulling = false;
          resetBanner();
          return false;
        }

        const t = Math.min(1, deltaY / PULL_SPAN);
        const pulled = (maxHeight - baseHeight) * (1 - Math.pow(1 - t, 2));
        const newHeight = Math.min(maxHeight, baseHeight + pulled);
        const progress = (newHeight - baseHeight) / (maxHeight - baseHeight);

        setPullHint(progress);
        bannerWrap.style.height = newHeight + 'px';
        banner.style.filter = 'blur(' + (progress * 3.5).toFixed(2) + 'px)';
        banner.style.setProperty('--pull-scale', (1 + progress * 0.08).toFixed(3));
        return true;
      };

      const pullEnd = () => {
        if (!isPulling) return;
        isPulling = false;

        const curH = parseFloat(bannerWrap.style.height) || baseHeight;
        if (curH >= maxHeight - 1) {
          leaveTo();
          return;
        }

        if (pullHint) pullHint.style.opacity = '0';
        bannerWrap.style.transition = 'height var(--pull-ms, 0.3s) cubic-bezier(0.25, 0.8, 0.5, 1)';
        banner.style.transition = 'filter var(--pull-ms, 0.3s) cubic-bezier(0.25, 0.8, 0.5, 1), transform var(--pull-ms, 0.3s) cubic-bezier(0.25, 0.8, 0.5, 1)';
        bannerWrap.style.height = baseHeight + 'px';
        banner.style.filter = 'blur(0px)';
        banner.style.setProperty('--pull-scale', '1');
      };

      const leaveTo = () => {
        if (leaving) return;
        leaving = true;
        if (typeof stopWeatherForLeave === 'function') stopWeatherForLeave();
        if (typeof pauseBgmForLeave === 'function') pauseBgmForLeave();
        document.documentElement.classList.add('leaving');
        setTimeout(() => {
          window.location.href = pickText('pull_jump_url', 'https://tanfojze.github.io/tanfojze/');
        }, 40);
      };

      /* —— 触摸：整页都能起手 —— */
      document.addEventListener('touchstart', (e) => {
        if (!e.touches || !e.touches.length) return;
        pullBegin(e.touches[0].clientY, 'touch');
      }, { passive: true });

      document.addEventListener('touchmove', (e) => {
        if (flagLocked) {
          if (e.cancelable) e.preventDefault();
          return;
        }
        if (!isPulling || pullSource !== 'touch' || !e.touches || !e.touches.length) return;
        if (pullMove(e.touches[0].clientY) && e.cancelable) e.preventDefault();
      }, { passive: false });

      document.addEventListener('touchend', () => { if (pullSource === 'touch') pullEnd(); });
      document.addEventListener('touchcancel', () => { if (pullSource === 'touch') pullEnd(); });

      /* —— 鼠标：先下拖 6px 才判定，避免误吃点击与选字 —— */
      const inPullZone = (target) => !!target && !!target.closest
        && !target.closest(PULL_BLOCK_SEL)
        && !!target.closest(PULL_ZONE_SEL);

      document.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || isPulling) return;
        if (!inPullZone(e.target)) return;
        mousePending = { y: e.clientY, x: e.clientX };
      });

      document.addEventListener('mousemove', (e) => {
        if (isPulling && pullSource === 'mouse') {
          if (pullMove(e.clientY) && e.cancelable) e.preventDefault();
          return;
        }
        if (!mousePending) return;
        const dy = e.clientY - mousePending.y;
        if (dy <= MOUSE_PULL_THRESHOLD || dy <= Math.abs(e.clientX - mousePending.x)) return;
        const y0 = mousePending.y;
        mousePending = null;
        if (!pullBegin(y0, 'mouse')) return;
        const sel = window.getSelection && window.getSelection();
        if (sel && sel.removeAllRanges) sel.removeAllRanges();
        if (e.cancelable) e.preventDefault();
        pullMove(e.clientY);
      });

      document.addEventListener('mouseup', () => {
        mousePending = null;
        if (pullSource === 'mouse') pullEnd();
      });

      window.addEventListener('blur', () => {
        mousePending = null;
        if (pullSource === 'mouse') pullEnd();
      });

      bannerWrap.addEventListener('transitionend', () => {
        if (!isPulling) {
          bannerWrap.style.transition = 'none';
          banner.style.transition = 'none';
        }
      });
    });
  