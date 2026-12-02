import { OPS_OBSERVABILITY_GUIDE_SCRIPT, OPS_OBSERVABILITY_GUIDE_STYLE } from './observability-page-guide.js';

/**
 * 移动端底部导航与按需使用指南。
 *
 * 底部 tab：≤720px 时复用现有 .side-nav / .module-tabs / .module-tab DOM（按钮
 * 本来就带 data-view 和 click 路由），CSS 把它变成 fixed 底栏；前 5 个高频模块
 * 平铺（脚本搬进 .nav-primary，resize 回桌面时还原），其余模块折叠进"更多"
 * 表。不引入新按钮或新路由逻辑。
 *
 * 使用指南与演示告警随工作台加载，由操作员主动开启。
 */
export const OPS_OBSERVABILITY_MOBILE_TOUR_STYLE = `
    /* 选择器都带 body.ops-observability 前缀：product-style 的移动端规则包在
       @scope (body.ops-observability) 里，scoped 选择器特异性比裸类名高，
       不加前缀会被同名的 720px scoped 规则压掉。 */
    @media(max-width:720px){
      body.ops-observability .app-shell{display:block;padding-bottom:calc(64px + env(safe-area-inset-bottom))}
      body.ops-observability .side-nav{position:fixed;left:0;right:0;bottom:0;top:auto;z-index:30;width:100%;height:auto;max-height:70vh;overflow:visible;border-right:0;border-top:1px solid var(--line);padding:0;background:var(--c2);box-shadow:0 -6px 18px var(--c63)}
      body.ops-observability .global-nav{display:none}
      body.ops-observability .module-tabs{display:flex;flex-wrap:nowrap;overflow:visible;gap:0;padding:0 calc(6px + env(safe-area-inset-right)) 0 calc(6px + env(safe-area-inset-left))}
      /* 折叠态：主 tab 由脚本搬进 .nav-primary（display:contents 在 <details> 上
         布局不生效，Chrome 已知行为），组容器整体隐藏。 */
      body.ops-observability .module-tabs:not(.mobile-expanded) .nav-group{display:none}
      body.ops-observability .module-tabs:not(.mobile-expanded) .nav-primary{display:flex;flex:1 1 auto;min-width:0;flex-wrap:nowrap;gap:0}
      body.ops-observability .module-tabs:not(.mobile-expanded) .module-tab:not(.mobile-primary){display:none}
      body.ops-observability .module-tab{flex:1 1 0;min-width:0;height:56px;flex-direction:column;justify-content:center;gap:3px;padding:6px 2px;border-radius:9px;font-size:10px;line-height:1.1;text-align:center;white-space:nowrap;overflow:hidden}
      body.ops-observability .module-tab:before{width:auto;margin:0;font-size:17px}
      body.ops-observability .module-tab .tab-count{position:absolute;top:5px;right:calc(50% - 26px);transform:scale(.9)}
      body.ops-observability .module-tab.active{box-shadow:inset 0 3px 0 var(--c373)}
      body.ops-observability .mobile-more-toggle{display:flex}
      body.ops-observability .mobile-more-toggle.expanded:before{content:"⌄"}
      /* 展开态：全部模块以网格列出（从底栏向上展开） */
      body.ops-observability .module-tabs.mobile-expanded{flex-direction:column;flex-wrap:wrap;max-height:62vh;overflow:auto;border-top:1px solid var(--line);background:var(--c2);padding:8px 10px calc(12px + env(safe-area-inset-bottom))}
      body.ops-observability .module-tabs.mobile-expanded .nav-group{display:block;margin:0}
      body.ops-observability .module-tabs.mobile-expanded .nav-section-toggle{display:flex}
      body.ops-observability .module-tabs.mobile-expanded .nav-group[open] .nav-section-toggle{min-height:40px;font-size:11px}
      body.ops-observability .module-tabs.mobile-expanded .nav-group-items{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:0}
      body.ops-observability .module-tabs.mobile-expanded .module-tab{display:flex;flex-direction:row;justify-content:flex-start;height:42px;font-size:12px;text-align:left;padding:7px 10px;gap:8px;white-space:nowrap}
      body.ops-observability .module-tabs.mobile-expanded .module-tab:before{width:20px;text-align:center}
      body.ops-observability .mobile-more-toggle{position:absolute;top:-46px;right:10px;width:56px;height:38px;border:1px solid var(--line);border-radius:10px;background:var(--c2);color:var(--text);font-size:11px;box-shadow:0 -4px 14px var(--c374);cursor:pointer;align-items:center;justify-content:center;flex-direction:column;gap:2px}
      body.ops-observability .mobile-more-toggle:before{content:"•••";font-size:13px;letter-spacing:1px}
      body.ops-observability .mobile-more-toggle span{font-size:9px}
    }
    @media(min-width:721px){body.ops-observability .mobile-more-toggle{display:none}}

    ${OPS_OBSERVABILITY_GUIDE_STYLE}
`;

export const OPS_OBSERVABILITY_SCRIPT_MOBILE_TOUR = `
      (function(){
        // ---- 移动端底部 tab：标记前 5 个高频模块，≤720px 时搬进主行 ----
        // Keep the bottom bar to five task-first destinations. Growth, SLO,
        // investigation and setup views remain one tap away in “更多”.
        try{
          document.querySelectorAll('.module-tab').forEach(tab=>{if(tab.dataset.mobilePrimary==='true')tab.classList.add('mobile-primary')});
          const tabs=document.querySelector('.module-tabs');
          const nav=document.querySelector('.side-nav');
          if(tabs&&nav&&document.createElement('button').classList){
            // <details> 上 display:contents 布局不生效，主 tab 需物理搬进
            // .nav-primary 才能成为底栏 flex 项；resize 回桌面时还原回原分组。
            const primary=document.querySelector('.nav-primary');
            const mql=window.matchMedia('(max-width:720px)');
            const moved=[];
            const applyMobileNav=()=>{
              if(!primary)return;
              if(mql.matches){
                if(moved.length)return;
                document.querySelectorAll('.module-tabs .module-tab.mobile-primary').forEach(btn=>{
                  if(btn.parentElement!==primary){moved.push({btn,parent:btn.parentElement,next:btn.nextSibling});primary.appendChild(btn)}
                });
              }else{
                while(moved.length){const {btn,parent,next}=moved.pop();parent.insertBefore(btn,next||null)}
                tabs.classList.remove('mobile-expanded');
                const moreButton=tabs.querySelector('.mobile-more-toggle');if(moreButton){moreButton.classList.remove('expanded');moreButton.setAttribute('aria-expanded','false')}
              }
            };
            try{mql.addEventListener('change',applyMobileNav)}catch(_){/* 旧浏览器忽略动态切换 */}
            // matchMedia change 在部分嵌入视图/模拟视口下不触发，resize 兜底。
            window.addEventListener('resize',()=>{if(mql.matches!==window.__lastMobileMatch){window.__lastMobileMatch=mql.matches;applyMobileNav()}},{passive:true});
            window.__lastMobileMatch=mql.matches;
            applyMobileNav();
            const more=document.createElement('button');
            more.type='button';more.className='module-tab mobile-more-toggle';more.setAttribute('aria-expanded','false');more.setAttribute('aria-controls','moduleTabs');
            const moreLabel=document.createElement('span');moreLabel.textContent='更多';more.appendChild(moreLabel);
            more.addEventListener('click',()=>{
              const expanded=!tabs.classList.contains('mobile-expanded');
              tabs.classList.toggle('mobile-expanded',expanded);
              more.classList.toggle('expanded',expanded);
              more.setAttribute('aria-expanded',String(expanded));
              if(expanded){const first=tabs.querySelector('.nav-section-toggle');if(first)first.focus()}
            });
            tabs.appendChild(more);
            // 切换主 tab 时收起"更多"面板
            tabs.addEventListener('click',event=>{const btn=event.target&&typeof event.target.closest==='function'?event.target.closest('.module-tab'):null;if(!btn||btn===more)return;const closing=tabs.classList.contains('mobile-expanded');if(btn.classList.contains('mobile-primary')||closing){tabs.classList.remove('mobile-expanded');more.classList.remove('expanded');more.setAttribute('aria-expanded','false');if(closing&&!btn.classList.contains('mobile-primary'))document.getElementById('mainContent')?.focus()}});
            tabs.addEventListener('keydown',event=>{if(event.key==='Escape'&&tabs.classList.contains('mobile-expanded')){event.preventDefault();tabs.classList.remove('mobile-expanded');more.classList.remove('expanded');more.setAttribute('aria-expanded','false');more.focus()}});
          }
        }catch(_){/* 移动栏增强失败不影响桌面 */}

        ${OPS_OBSERVABILITY_GUIDE_SCRIPT}
      })();
`;
