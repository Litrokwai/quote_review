(() => {
  'use strict';
  const root = document.getElementById('linkage');
  const id = name => document.getElementById('lk-' + name);
  const read = key => JSON.parse(document.getElementById(key).textContent);
  const {dates, buildModel, classify, stockData, alignedPositions, ipoWarmup} = window.reviewLinkage;
  const finite = Number.isFinite;
  const sum = values => values.reduce((a,b) => a + b, 0);
  const mean = values => values.length ? sum(values) / values.length : null;
  const ratio = (a,b) => b ? a * 100 / b : null;
  const fixed = (x,n=2) => finite(x) ? x.toFixed(n) : '—';
  const pct = x => finite(x) ? fixed(x)+'%' : '—';
  const rho = x => fixed(x,3);
  const escape = value => String(value ?? '—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const color = x => `<span class="${x>0?'lk-pos':x<0?'lk-neg':''}">${pct(x)}</span>`;
  const table = (heads,rows) => `<div class="lk-scroll"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(cell=>`<td>${cell ?? '—'}</td>`).join('')}</tr>`).join('')}</tbody></table>${rows.length?'':'<p>此范围暂无有效样本</p>'}</div>`;
  const tiles = entries => `<div class="lk-tiles">${entries.map(([label,value])=>`<div><small>${label}</small><strong>${value}</strong></div>`).join('')}</div>`;
  const option = (key,label) => `<option value="${escape(key)}">${escape(label)}</option>`;
  const button = (action,key,label) => `<button data-${action}="${escape(key)}">${escape(label)}</button>`;
  const panels = ['主线切换','行业 × 概念','个股收益归因','核心个股','昨日涨停反馈','概念生命周期','个股联动分组'];
  let lookup, review, benchmark, orders, day, end, symbol, concept, universe, buckets, industries;
  let tab=0, page=0, metric=0, cell='', period=20, threshold=.65, filter='', scope='触板', query='';
  const events = new Map();
  const cache = new Map();
  const name = code => lookup.stocks[code]?.name || code;
  const label = code => lookup.concepts[code] || code;
  const stockButton = code => button('stock',code,name(code)) + ` <small>${escape(code.slice(0,6))}</small>`;
  const conceptButton = code => code ? button('concept',code,label(code)) : '—';
  const quote = (code,date=day) => lookup.days[date]?.[code];
  const event = (code,side='up',date=day) => events.get([date,code,side].join('|'));
  const sealed = (code,date=day) => !!event(code,'up',date)?.sealed;
  const members = () => buckets.get(concept) || [];
  const previous = date => dates[dates.indexOf(date)-1];
  function model(code,n,at=end) {
    const key=[code,n,at].join('|');
    if(!cache.has(key)) {
      if(cache.size>=64) cache.delete(cache.keys().next().value);
      cache.set(key,buildModel({symbol:code,window:n,end:at,level:'auto'}));
    }
    return cache.get(key);
  }
  function sequence(code) {
    const warm = ipoWarmup?.bySymbol?.[code];
    return dates.map((date,i)=>{
      if(warm && warm[0]<=date && date<=warm[1]) return null;
      const pos=alignedPositions[i];
      return stockData.returns[code]?.[pos] ?? stockData.history?.[code]?.[pos];
    });
  }
  function performance(code,n,at=end) {
    if(at+1<n) return null;
    const changes=sequence(code).slice(at-n+1,at+1).filter(finite);
    return changes.length>=Math.ceil(n*.8) ? (changes.reduce((p,r)=>p*(1+r/100),1)-1)*100 : null;
  }
  function stats(list,date=day) {
    const hits=list.filter(code=>event(code,'up',date)).length;
    const up=list.filter(code=>sealed(code,date)).length;
    const down=list.filter(code=>event(code,'down',date)?.sealed).length;
    const avg=mean(list.map(code=>quote(code,date)?.[1]).filter(finite));
    return {size:list.length,hits,up,down,avg,rate:ratio(up,list.length),success:ratio(up,hits)};
  }
  function paging(list,format,size=20) {
    const pages=Math.max(1,Math.ceil(list.length/size));
    page=Math.max(0,Math.min(pages-1,page));
    return format(list.slice(page*size,(page+1)*size))+`<div class="lk-page">${list.length} 条 <button data-page="-1" ${page?'':'disabled'}>上一页</button>${page+1} / ${pages}<button data-page="1" ${page+1<pages?'':'disabled'}>下一页</button></div>`;
  }
  function selectControl(key,items,current) {
    return `<select aria-label="${key}" data-control="${key}">${items.map(item=>option(item,item).replace('<option ',String(item)===String(current)?'<option selected ':'<option ')).join('')}</select>`;
  }
  function chooseStock(code,keep=false) {
    symbol=code;
    id('stock').value=name(code)+' '+code;
    const preferred=model(code,60).concept.find(c=>finite(c.raw));
    const codes=quote(code)[6];
    if(!keep || !codes.includes(concept)) concept=codes.includes(preferred?.code)?preferred.code:codes[0] || '';
    id('concept').value=concept;
  }
  function changeDay(date) {
    day=date; end=dates.indexOf(day); page=0; cell=''; filter=''; cache.clear();
    id('day').value=day;
    universe=Object.keys(lookup.days[day]);
    buckets=new Map(); industries=new Map();
    for(const code of universe){
      const q=quote(code);
      for(const key of new Set(q[6])){
        if(!buckets.has(key)) buckets.set(key,[]);
        buckets.get(key).push(code);
      }
      const industry=q[5] || '未分类';
      if(!industries.has(industry)) industries.set(industry,[]);
      industries.get(industry).push(code);
    }
    id('names').innerHTML=universe.map(code=>option(name(code)+' '+code,code)).join('');
    id('concept').innerHTML=option('','请选择概念')+[...buckets.keys()].sort((a,b)=>label(a).localeCompare(label(b),'zh')).map(c=>option(c,label(c))).join('');
    const first=universe.find(c=>sealed(c)&&quote(c)[6].length) || universe[0];
    chooseStock(quote(symbol)?symbol:first,true);
    const all=stats(universe);
    id('summary').textContent=`沪深主板 ${all.size} 只 · 涨停 ${all.up} · 跌停 ${all.down} · 触板 ${all.hits}`;
    draw();
  }
  function leader(code,n){
    const m=model(code,n);
    const verdict=classify(m);
    return {n,industry:m.chosen.industry,best:verdict.best,tag:verdict.label};
  }
  function transition(long,short){
    if(!long.best || !short.best) return '样本不足';
    if(long.tag==='更贴近行业' && short.tag==='更贴近概念') return '行业转概念';
    if(long.tag==='更贴近概念' && short.tag==='更贴近行业') return '概念转行业';
    if(short.tag.startsWith('低相关')) return /主升|启动/.test(short.tag)?'独立走强':'联动偏弱';
    if(long.best.code!==short.best.code) return short.tag==='更贴近概念'?'概念切换候选':'领先概念变化';
    const delta=short.best.raw-long.best.raw;
    if(delta>=.15 && short.best.partial>=.25) return '主线强化';
    return delta<=-.15?'联动减弱':'相对稳定';
  }
  function switches(){
    const track=[120,60,20].map(n=>leader(symbol,n));
    const top=track.map(t=>[t.n+' 日',escape(t.industry?.name),rho(t.best?.industry??t.industry?.raw),conceptButton(t.best?.code),rho(t.best?.raw),rho(t.best?.partial),t.best?.n??'—',t.tag]);
    const watch=universe.filter(c=>scope==='触板'?event(c):scope==='封板'?sealed(c):quote(c)[6].includes(concept));
    const rows=watch.map(code=>{
      const a=leader(code,60),b=leader(code,20);
      const base=model(code,60).concept.find(item=>item.code===b.best?.code);
      const change=finite(base?.raw)&&finite(b.best?.raw)?b.best.raw-base.raw:null;
      return {code,a,b,change,tag:transition(a,b)};
    }).sort((a,b)=>(b.change??-9)-(a.change??-9));
    const tags=['全部变化',...new Set(rows.map(r=>r.tag))];
    if(!tags.includes(filter)) filter=tags[0];
    const selected=rows.filter(r=>filter===tags[0]||r.tag===filter);
    return `<h2>${escape(name(symbol))} · ${transition(track[1],track[2])}</h2>`+table(['周期','申万行业','行业 ρ','代表概念','概念 ρ','偏相关','共同日','判断'],top)+
      `<div class="link-line">${selectControl('观察范围',['触板','封板','所选概念'],scope)}${selectControl('变化类型',tags,filter)}<small>按同一概念 20 日与 60 日相关系数之差排序</small></div>`+
      paging(selected,list=>table(['个股','当日','行业','60 日代表','20 日代表','Δρ','20 日偏相关','变化'],list.map(r=>[stockButton(r.code),color(quote(r.code)[1]),escape(quote(r.code)[5]),conceptButton(r.a.best?.code),conceptButton(r.b.best?.code),rho(r.change),rho(r.b.best?.partial),r.tag])))+
      '<p>沿用个股跟随页的自动行业与代表概念口径。60 日和 20 日代表改变时，短期达到概念主导门槛才列为切换候选。同概念 ρ 增加至少 0.15 且偏相关 ≥ 0.25 记为强化，降低至少 0.15 记为减弱。点击个股查看三周期，点击概念查看核心成员。</p>';
  }
  const metrics=['涨停家数','涨停率','平均涨幅','封板率','成交额变化'];
  function matrix(){
    const keys=[...buckets.keys()].filter(c=>label(c).toLowerCase().includes(query.toLowerCase()));
    const strength=new Map(keys.map(c=>[c,stats(buckets.get(c))]));
    keys.sort((a,b)=>strength.get(b).up-strength.get(a).up || strength.get(b).rate-strength.get(a).rate);
    if(!query && keys.includes(concept)) keys.unshift(...keys.splice(keys.indexOf(concept),1));
    id('options').innerHTML=selectControl('矩阵指标',metrics,metrics[metric])+`<input aria-label="概念关键词" placeholder="概念关键词，回车筛选" data-control="概念关键词" value="${escape(query)}"><small>格内下方为交集家数，点击查看股票</small>`;
    let detail='';
    const grid=paging(keys,columns=>{
      if(!columns.length)return '<p>没有匹配的概念</p>';
      const rows=[];
      for(const [industry,list] of industries){
        const cells=columns.map(key=>{
          const intersection=list.filter(c=>quote(c)[6].includes(key));
          if(!intersection.length) return '—';
          const s=stats(intersection);
          const both=intersection.filter(c=>finite(quote(c,previous(day))?.[3])&&finite(quote(c)[3]));
          const growth=ratio(sum(both.map(c=>quote(c)[3])),sum(both.map(c=>quote(c,previous(day))[3])));
          const value=[s.up,s.rate,s.avg,s.success,finite(growth)?growth-100:null][metric];
          const token=industry+'|'+key;
          if(cell===token) detail=`<h2>${escape(industry)} × ${escape(label(key))} · ${s.size} 只</h2>`+stockTable(intersection);
          const intensity=Math.min(.7,Math.abs(value||0)/[6,25,8,150,100][metric]);
          return `<button class="lk-heat" aria-pressed="${cell===token}" data-cell="${escape(token)}" style="background:rgba(${value<0?'32,180,125':'223,65,76'},${intensity})">${metric?pct(value):value}<br><small>${s.size} 只</small></button>`;
        });
        if(cells.some(x=>x!=='—')) rows.push([escape(industry),...cells]);
      }
      return table(['申万一级',...columns.map(c=>conceptButton(c))],rows);
    },8);
    return grid+detail+'<p>所选概念置顶，其余按涨停家数、涨停率排序。涨停率以交集股票数为分母，封板率以触板数为分母。成交额变化比较连续两天有成交额的同一批股票。</p>';
  }
  function stockTable(codes){
    return table(['个股','申万一级','当日涨幅','成交额 / 亿','状态'],codes.slice().sort((a,b)=>quote(b)[1]-quote(a)[1]).map(c=>[stockButton(c),escape(quote(c)[5]),color(quote(c)[1]),fixed(quote(c)[3]/1e8),sealed(c)?'封板':event(c)?'炸板':'—']));
  }
  // Sequential residualization assigns shared variation to the broader factor first.
  function attribution(n,industry,group,stock){
    const start=end-n+1;
    const sample=[];
    for(let i=Math.max(0,start-60);i<=end;i++){
      const values=[benchmark.get(dates[i]),industry?.returns[i],group?.returns[i],stock[i]];
      if(values.every(finite)) sample.push({i,values});
    }
    const train=sample.filter(row=>row.i<start),test=sample.filter(row=>row.i>=start);
    const coverage = [n+' 日', train.length, `${test.length}/${n}`];
    if(train.length<48 || test.length!==n) return [...coverage,'样本不足','—','—','—','—','—'];
    const cols=[0,1,2,3].map(k=>sample.map(row=>row.values[k]));
    const avg=col=>mean(col.slice(0,train.length));
    const y=cols.pop();
    const baseline=avg(y);
    const target=y.map(v=>v-baseline);
    const impact=[];
    const dot=(a,b)=>sum(a.slice(0,train.length).map((v,i)=>v*b[i]));
    for(let j=0;j<3;j++){
      const factor=cols[j];
      const center=avg(factor);
      const centered=factor.map(v=>v-center);
      const norm=dot(centered,centered);
      if(norm<1e-8) return [...coverage,'因子共线','—','—','—','—','—'];
      const beta=dot(target,centered)/norm;
      impact.push(factor.map(v=>v*beta));
      for(let k=j+1;k<3;k++){
        const loading=dot(cols[k],centered)/norm;
        const otherMean=avg(cols[k]);
        cols[k]=cols[k].map((v,i)=>v-loading*centered[i]-otherMean);
      }
    }
    const parts=[0,0,0,0];
    let wealth=1;
    for(let i=train.length;i<sample.length;i++){
      const effects=impact.map(series=>series[i]);
      effects.push(y[i]-sum(effects));
      effects.forEach((v,k)=>{parts[k]+=wealth*v});
      wealth*=1+y[i]/100;
    }
    const error = sum(parts)-(wealth-1)*100;
    return [...coverage,...parts.map(color),color((wealth-1)*100),fixed(Math.abs(error),5)];
  }
  function explain(){
    const m=model(symbol,60),industry=m.chosen.industry,group=m.concept.find(c=>c.code===concept);
    if(!group || !industry) return '<p>请在观察个股所属概念中选择有效对照，或更换样本充足的股票。</p>';
    return `<h2>${escape(name(symbol))} · 沪深300 → ${escape(industry.name)} → ${escape(group.name)}</h2>`+
      table(['区间','拟合日','有效日','大盘贡献','行业贡献','概念贡献','个股剩余','实际收益','误差 / 百分点'],[1,5,20].map(n=>attribution(n,industry,group,m.stock)))+
      '<p>按所选日的行业与概念回看，使用区间前 60 个交易日估计系数，至少 48 个共同样本。先剔除市场，再剔除行业的共同波动。贡献按每日期初净值累积，个股剩余包含截距和模型误差。区间内缺行情或对照缺失时显示样本不足。结果为统计分解。</p>';
  }
  function tradingMinute(time){
    if(!time) return null;
    const [hours,minutes,seconds]=time.split(':').map(Number);
    return hours*60+minutes+(seconds||0)/60-(hours>=13?90:0);
  }
  function core(){
    const list=members();
    const total=sum(list.map(code=>quote(code)[3]||0));
    const byCap=list.slice().sort((a,b)=>quote(b)[4]-quote(a)[4]);
    const byAmount=list.slice().sort((a,b)=>quote(b)[3]-quote(a)[3]);
    const top=Math.max(1,Math.ceil(list.length*.1));
    const times=list.filter(c=>sealed(c)).map(c=>tradingMinute(event(c).firstSealTime)).filter(finite);
    const earliest=Math.min(...times);
    const peak=Math.max(0,...list.filter(c=>sealed(c)).map(c=>event(c).height));
    const changes=new Map(list.map(code=>[code,performance(code,20)]));
    const avg=mean([...changes.values()].filter(finite));
    const rows=list.map(code=>{
      const q=quote(code), hit=event(code), time=tradingMinute(hit?.firstSealTime);
      const excess=finite(changes.get(code))?changes.get(code)-avg:null;
      const after=n=>finite(time)?times.filter(t=>t>time && t<=time+n).length:null;
      const roles=[];
      if(hit?.sealed && hit.height===peak && peak>=2) roles.push('情绪龙头');
      if(hit?.sealed && time===earliest && times.length>=2) roles.push('先锋');
      if(list.length>=5 && q[4]>0 && byCap.indexOf(code)<top && byAmount.indexOf(code)<top) roles.push('中军');
      if(excess>=15) roles.push('趋势强势');
      if(hit?.sealed && hit.height===1 && excess<0) roles.push('补涨候选');
      if(hit?.sealed && finite(time) && time>earliest && !roles.length) roles.push('后排');
      if(!roles.length && excess<=-15) roles.push('掉队');
      const order=orders[[day,code,'up'].join('|')];
      return {code,q,hit,time,roles,excess,after,order};
    }).sort((a,b)=>Number(!!b.hit?.sealed)-Number(!!a.hit?.sealed) || (b.hit?.height||0)-(a.hit?.height||0) || (a.time??Infinity)-(b.time??Infinity) || b.q[3]-a.q[3]);
    const s=stats(list);
    return tiles([['成分股',list.length],['触板 / 封板',`${s.hits} / ${s.up}`],['有首次封板时间',times.length],['概念等权涨幅',color(s.avg)]])+
      paging(rows,batch=>table(['个股','角色','涨跌幅','板数','首次封板','后续 10 / 30 分钟','成交占比','市值 / 亿','封单 / 万元','20 日超额'],batch.map(r=>[
        stockButton(r.code),r.roles.join(' · ') || (r.hit&&!r.hit.sealed?'炸板':'—'),color(r.q[1]),r.hit?.sealed?r.hit.height:'—',r.hit?.firstSealTime,
        finite(r.time)?`${r.after(10)} / ${r.after(30)}`:'—',pct(ratio(r.q[3],total)),r.q[4]?fixed(r.q[4]/1e8):'—',r.order?.amount!=null?fixed(r.order.amount/1e4):'—',color(r.excess)
      ])))+'<p>情绪龙头为最高连板且至少 2 板。至少两只有时刻时，最早封板为先锋。中军要求组内至少 5 只、市值和成交额均排前 10%。20 日收益较成分均值高或低 15 个百分点标为趋势强势或掉队，落后均值的首板为补涨候选。后续家数统计同概念收盘封板股首次封板时序，扣除午休。</p>';
  }
  function feedback(){
    const prev=previous(day);
    if(!lookup.days[prev]) return '<p>缺少上一交易日的复盘记录。</p>';
    const prior=review.events.filter(e=>e.date===prev && e.sealed && e.direction==='up');
    const rows=prior.map(e=>{
      const code=e.symbol;
      const industry=quote(code,prev)?.[5];
      const group=leaderAt(code,prev);
      const change=sequence(code)[end];
      const peerReturn=condition=>mean(Object.keys(lookup.days[prev]).filter(c=>c!==code && condition(quote(c,prev))).map(c=>quote(c)?.[1]).filter(finite));
      const industryAvg=industry?peerReturn(q=>q[5]===industry):null;
      const conceptAvg=group?peerReturn(q=>q[6].includes(group)):null;
      const tone=!finite(industryAvg)||!finite(conceptAvg)?'对照不足':industryAvg>0?(conceptAvg>0?'行业概念同涨':'行业偏强'):(conceptAvg>0?'概念偏强':'行业概念均未涨');
      return {code,level:e.height,industry,group,change,industryAvg,conceptAvg,tone};
    });
    const valid=rows.filter(r=>finite(r.change));
    return tiles([['昨日封板',rows.length],['今日有效',valid.length],['平均收益',color(mean(valid.map(r=>r.change)))],['正收益占比',pct(ratio(valid.filter(r=>r.change>0).length,valid.length))],['今日再封板',rows.filter(r=>sealed(r.code)).length]])+
      table(['昨日封板股','板数','申万一级','昨日代表概念','行业同伴','概念同伴','今日收益','联动表现','今日状态'],rows.sort((a,b)=>(b.change??-99)-(a.change??-99)).map(r=>[
        quote(r.code)?stockButton(r.code):escape(name(r.code)),r.level,escape(r.industry),buckets.has(r.group)?conceptButton(r.group):escape(label(r.group)),color(r.industryAvg),color(r.conceptAvg),color(r.change),r.tone,
        sealed(r.code)?'晋级':event(r.code,'down')?.sealed?'跌停':event(r.code)?'炸板':finite(r.change)?'未封板':'缺行情'
      ]))+`<p>按 ${prev} 收盘时的 60 日代表概念和申万一级行业分组。剔除观察股后，取昨日同组且今日在池的股票等权涨幅。</p>`;
  }
  function leaderAt(code,date){
    return classify(model(code,60,dates.indexOf(date))).best?.code;
  }
  function lifecycle(){
    const history=[];
    for(const date of lookup.dates.filter(d=>d<=day)){
      const list=Object.keys(lookup.days[date]).filter(code=>quote(code,date)[6].includes(concept));
      if(!list.length) continue;
      const s=stats(list,date);
      const prior=history.at(-1);
      const contiguous=prior?.date===previous(date);
      const feedbacks=contiguous?prior.winners.map(c=>quote(c,date)?.[1]).filter(finite):[];
      const premium=mean(feedbacks);
      const net=s.up-s.down;
      const phases=['启动','发酵','主升','高潮','修复'];
      let stage='平淡';
      if(list.length<5) stage='样本偏少';
      else if(!contiguous) stage='观察';
      else if(net<0 || (premium<0 && s.up===0 && prior.up>0)) stage='退潮';
      else if(s.hits>=2 && (s.success<50 || premium<0)) stage='分歧';
      else if(s.up>0 && ['分歧','退潮'].includes(prior.stage) && net>prior.net) stage='修复';
      else if(s.up>=3 && s.rate>=5 && s.success>=70) stage='高潮';
      else if(s.up>=2 && phases.includes(prior.stage) && s.rate>=prior.rate && premium>0) stage='主升';
      else if(s.up>prior.up && prior.up>0) stage='发酵';
      else if(s.up>0 && !prior.up) stage='启动';
      else if(s.up>0) stage='延续';
      else if(s.avg>1) stage='潜伏观察';
      history.push({...s,date,premium,stage,net,winners:list.filter(code=>sealed(code,date))});
    }
    const latest=history.at(-1);
    if(!latest)return '<p>暂无概念历史。</p>';
    return tiles([['当前阶段',latest.stage],['封板净反馈',latest.net],['昨日封板股溢价',color(latest.premium)],['观察天数',history.length]])+
      table(['交易日','阶段','样本','涨停','跌停','净反馈','涨停率','封板率','昨日封板溢价','等权收益'],history.reverse().map(r=>[r.date,r.stage,r.size,r.up,r.down,r.net,pct(r.rate),pct(r.success),color(r.premium),color(r.avg)]))+
      '<p>按每日有效成分统计。少于 5 只标为样本偏少。净反馈为涨停减跌停，负值优先标退潮。触板至少 2 只且封板率低于 50% 或昨日封板股平均收益为负时提示分歧。涨停至少 3 只、占比 ≥5%、封板率 ≥70% 时提示高潮。阶段按经验规则逐日判断。</p>';
  }
  function clusters(){
    id('options').innerHTML='观察周期 '+selectControl('周期',[20,60,120],period)+' 日　组内最低相关 '+selectControl('最低相关',[.5,.6,.65,.7,.8,.9],threshold);
    if(end+1<period) return '<p>当前日期的历史窗口不足，请缩短观察周期。</p>';
    const list=members().slice().sort((a,b)=>quote(b)[3]-quote(a)[3] || a.localeCompare(b));
    const series=list.map(code=>sequence(code).slice(end-period+1,end+1));
    const minimum=Math.ceil(period*.8);
    const groups=[], single=[], insufficient=[];
    function similarity(a,b){
      let n=0,x=0,y=0,xx=0,xy=0,yy=0;
      for(let i=0;i<period;i++){
        const left=series[a][i], right=series[b][i];
        if(!finite(left)||!finite(right))continue;
        n++;x+=left;y+=right;xx+=left*left;xy+=left*right;yy+=right*right;
      }
      const vx=n*xx-x*x, vy=n*yy-y*y;
      if(n<minimum || vx<=1e-10 || vy<=1e-10) return null;
      return Math.max(-1,Math.min(1,(n*xy-x*y)/Math.sqrt(vx*vy)));
    }
    for(let i=0;i<list.length;i++){
      if(similarity(i,i)===null){insufficient.push(list[i]);continue;}
      let best=null, bestScore=-1, floor=1;
      for(const group of groups){
        const correlations=group.indices.map(j=>similarity(i,j));
        if(correlations.some(v=>!finite(v)||v<threshold))continue;
        const score=mean(correlations);
        if(score>bestScore){bestScore=score;best=group;floor=Math.min(...correlations);}
      }
      if(best){best.indices.push(i);best.floor=Math.min(best.floor,floor);}
      else groups.push({indices:[i],floor:1});
    }
    const rows=[];
    for(const group of groups.sort((a,b)=>b.indices.length-a.indices.length)){
      const codes=group.indices.map(i=>list[i]);
      if(codes.length===1){single.push(codes[0]);continue;}
      const industries=new Set(codes.map(c=>quote(c)[5]).filter(Boolean));
      const s=stats(codes);
      rows.push([`联动组 ${rows.length+1}`,codes.length,rho(group.floor),industries.size,color(s.avg),s.up,`<div class="lk-members">${codes.map(stockButton).join(' ')}</div>`]);
    }
    const more=(title,codes)=>codes.length?`<details><summary>${title} · ${codes.length} 只</summary><div class="lk-members">${codes.map(stockButton).join(' ')}</div></details>`:'';
    return tiles([['概念成员',list.length],['联动组数',rows.length],['单独走势',single.length],['样本不足或无波动',insufficient.length]])+
      table(['分组','家数','最低 ρ','行业数','当日均涨幅','涨停','组内个股'],rows)+more('独立成员',single)+more('样本不足或无波动',insufficient)+
      `<p>按当日成交额降序依次加入平均相关性最高的合格组。组内每对股票至少 ${minimum} 个共同收益日，且相关系数达到所选门槛。顺序会影响分组。</p>`;
  }
  const views=[switches,matrix,explain,core,feedback,lifecycle,clusters];
  function draw(){
    id('options').replaceChildren();
    id('hint').textContent='';
    for(const button of id('tabs').children) button.setAttribute('aria-pressed',String(+button.dataset.tab===tab));
    const needsGroup=[2,3,5,6].includes(tab);
    id('output').innerHTML=needsGroup&&!concept ? '<p>请选择财联社概念。</p>' : views[tab]();
  }
  function changeTab(next){
    tab=next; page=0; cell=''; filter='';draw();
  }
  function chooseConcept(key){
    concept=key;
    if(key&&!quote(symbol)[6].includes(key)){
      const codes=members();
      chooseStock(codes.find(c=>sealed(c))||codes[0],true);
    }
    id('concept').value=key;
    page=0;cell='';query='';filter='';
  }
  function findStock(){
    const text=id('stock').value.trim().toUpperCase();
    const code=universe.find(c=>[c,c.slice(0,6),name(c).toUpperCase(),(name(c)+' '+c).toUpperCase()].includes(text));
    if(!code){id('hint').textContent='请从当日主板股票列表中选择';return;}
    chooseStock(code);
    changeTab(tab===2?2:0);
  }
  function initialize(){
    lookup=read('stock-lookup-data');
    review=read('embedded-data');
    const market=read('market-daily-returns');
    benchmark=new Map(market.dates.map((date,i)=>[date,market.benchmarks['000300.SH']?.returns[i]]));
    orders=read('seal-orders-data').orders || {};
    for(const item of review.events)events.set([item.date,item.symbol,item.direction].join('|'),item);
    const available=lookup.dates.filter(date=>dates.includes(date)&&review.dates.includes(date)&&Object.keys(lookup.days[date]||{}).length);
    if(!available.length){id('output').textContent='暂无共同复盘日。';return;}
    id('day').innerHTML=available.slice().reverse().map(date=>option(date,date)).join('');
    id('tabs').innerHTML=panels.map((title,index)=>button('tab',index,title)).join('');
    id('day').onchange=()=>changeDay(id('day').value);
    id('stock').onfocus=()=>id('stock').select();
    id('stock').onchange=findStock;
    id('stock').onkeydown=e=>{if(e.key==='Enter')findStock()};
    id('concept').onchange=()=>{chooseConcept(id('concept').value);draw()};
    id('follow').onclick=()=>document.dispatchEvent(new CustomEvent('quote-review:open-driver',{detail:{symbol,date:day}}));
    const chosen=document.getElementById('review-date')?.value;
    changeDay(available.includes(chosen)?chosen:available.at(-1));
  }
  root.addEventListener('click',e=>{
    const target=e.target.closest('button');
    if(!target)return;
    const action=target.dataset;
    if(action.tab!=null)changeTab(+action.tab);
    else if(action.page){page+=+action.page;cell='';draw();}
    else if(action.stock){
      if(tab===1 && cell) concept=cell.split('|').at(-1);
      chooseStock(action.stock,tab!==0);
      changeTab(tab===0?0:2);
    }else if(action.concept){chooseConcept(action.concept);changeTab(3);}
    else if(action.cell){
      cell=action.cell;draw();
      id('output').querySelector('h2')?.scrollIntoView({block:'center'});
    }
  });
  root.addEventListener('change',e=>{
    const key=e.target.dataset.control;
    if(!key)return;
    const value=e.target.value;
    if(key==='矩阵指标')metric=metrics.indexOf(value);
    if(key==='概念关键词')query=value.trim();
    if(key==='观察范围')scope=value;
    if(key==='变化类型')filter=value;
    if(key==='周期')period=+value;
    if(key==='最低相关')threshold=+value;
    page=0;cell='';draw();
  });
  function open(){if(!root.hidden&&!lookup)initialize()}
  new MutationObserver(open).observe(root,{attributeFilter:['hidden']});
  open();
})();
