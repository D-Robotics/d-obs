/** Browser forms for explicit operator records; never generates measurements or verdicts. */
export const VISION_WORKSHOP_ACCEPTANCE_SCRIPT = String.raw`
  const acceptancePlanDrafts = new Map();
  const acceptanceRecordDrafts = new Map();
  const captureSceneDrafts = new Map();
  function acceptanceCheck(label, control) { const node = field(label, control); node.classList.add('acceptance-check'); return node; }
  function acceptanceText(value, update, limit, multiline = false) {
    const control = multiline ? make('textarea') : input('text'); control.value = clean(value); control.maxLength = limit;
    control.addEventListener('input', () => update(control.value)); return control;
  }
  function acceptanceNumber(value, update) {
    const control = input('number', value); control.step = 'any'; control.addEventListener('input', () => update(control.value)); return control;
  }
  function acceptanceFinite(value, label) {
    if (clean(value).trim() === '' || !Number.isFinite(Number(value))) throw new Error(label + '需要填写实际有限数值；空白不能作为 0。');
    return Number(value);
  }
  function renderAcceptancePlanEditor(parent, report) {
    const experimentId = state.experiment.id; const detail = make('details', 'advanced'); detail.appendChild(make('summary', '', '设置场景、照明与验收标准'));
    const holder = make('div', 'advanced-body'); detail.appendChild(holder);
    const blank = () => ({ scene: '', lighting: '', next: 2, criteria: [{ id: 'criterion_1', label: '', kind: '', required: true, unit: '', operator: '', minimum: '', maximum: '', method: '' }] });
    if (!acceptancePlanDrafts.has(experimentId)) acceptancePlanDrafts.set(experimentId, blank());
    const redraw = () => {
      holder.replaceChildren(); const draft = acceptancePlanDrafts.get(experimentId);
      holder.appendChild(make('p', 'hint', '保存会生成新的标准版本，旧验收不会自动延用。阈值、单位和方法由实际项目确定，系统不预填画质合格值。'));
      if (report.acceptancePlan) holder.appendChild(button('使用当前标准重新编辑', () => {
        const plan = report.acceptancePlan; acceptancePlanDrafts.set(experimentId, { scene: plan.scene, lighting: plan.lighting, next: 1, criteria: arr(plan.criteria).map(row => ({ ...row, unit: row.unit || '', operator: row.operator || '', minimum: row.minimum === undefined ? '' : clean(row.minimum), maximum: row.maximum === undefined ? '' : clean(row.maximum), method: row.method || '' })) }); redraw();
      }));
      const form = make('form'); const context = make('div', 'grid');
      append(context, field('验收场景', acceptanceText(draft.scene, value => { draft.scene = value; }, 120), true), field('实际照明与固定条件', acceptanceText(draft.lighting, value => { draft.lighting = value; }, 1000, true), true)); form.appendChild(context);
      const rows = make('div', 'cards'); form.appendChild(rows);
      const add = button('增加验收项目', () => {
        if (draft.criteria.length >= 32) return; let id; do { id = 'criterion_' + draft.next++; } while (draft.criteria.some(row => row.id === id));
        draft.criteria.push({ id, label: '', kind: '', required: true, unit: '', operator: '', minimum: '', maximum: '', method: '' }); renderRows();
      });
      function renderRows() {
        rows.replaceChildren(); draft.criteria.forEach((row, index) => {
          const card = make('fieldset', 'asset-card'); card.appendChild(make('legend', '', '验收项目 ' + (index + 1)));
          const grid = make('div', 'grid'); const kind = select([['', '选择观察或测量'], ['visual', '人工观察'], ['measurement', '数值测量']], row.kind);
          append(grid, field('项目名称', acceptanceText(row.label, value => { row.label = value; }, 160)), field('记录方式', kind));
          const required = input('checkbox'); required.checked = row.required === true; required.addEventListener('change', () => { row.required = required.checked; }); grid.appendChild(acceptanceCheck('必验项目', required));
          const numeric = make('div', 'grid'); const operator = select([['', '选择阈值关系'], ['lte', '不大于'], ['gte', '不小于'], ['between', '介于']], row.operator);
          const lower = field('最低值', acceptanceNumber(row.minimum, value => { row.minimum = value; })); const upper = field('最高值', acceptanceNumber(row.maximum, value => { row.maximum = value; }));
          append(numeric, field('测量单位', acceptanceText(row.unit, value => { row.unit = value; }, 80)), field('阈值关系', operator), lower, upper);
          const visibility = () => { numeric.hidden = row.kind !== 'measurement'; lower.hidden = row.operator !== 'gte' && row.operator !== 'between'; upper.hidden = row.operator !== 'lte' && row.operator !== 'between'; };
          kind.addEventListener('change', () => { row.kind = kind.value; visibility(); }); operator.addEventListener('change', () => { row.operator = operator.value; visibility(); }); visibility();
          append(card, grid, numeric, field('判定或测量方法', acceptanceText(row.method, value => { row.method = value; }, 1000, true), true, '数值项目必须写明实际测量方法；观察项目可记录判定方法。'), button('移除验收项目', () => { if (draft.criteria.length > 1) { draft.criteria = draft.criteria.filter(item => item !== row); renderRows(); } }, false, draft.criteria.length === 1)); rows.appendChild(card);
        }); add.disabled = state.busy || draft.criteria.length >= 32;
      }
      renderRows(); const save = make('button', 'btn primary', '保存新验收标准'); save.type = 'submit'; save.disabled = state.busy || arr(report.acceptancePlans).length >= 16;
      const actions = make('div', 'actions'); append(actions, add, save); form.appendChild(actions);
      if (arr(report.acceptancePlans).length >= 16) form.appendChild(make('p', 'hint', '本实验的标准版本已达到上限；已有证据可导出，新标准请使用新实验。'));
      form.addEventListener('submit', event => {
        event.preventDefault(); if (save.disabled || state.busy || state.experiment.id !== experimentId) return;
        let body;
        try {
          if (!draft.scene.trim() || !draft.lighting.trim()) throw new Error('请填写实际场景、照明与固定条件。');
          if (!draft.criteria.length || !draft.criteria.some(row => row.required)) throw new Error('至少需要一个必验项目。');
          body = { scene: draft.scene.trim(), lighting: draft.lighting.trim(), criteria: draft.criteria.map((row, index) => {
            if (!row.label.trim() || !['visual', 'measurement'].includes(row.kind)) throw new Error('验收项目 ' + (index + 1) + '需要名称和记录方式。');
            const result = { id: row.id, label: row.label.trim(), kind: row.kind, required: row.required === true, ...(row.method.trim() ? { method: row.method.trim() } : {}) };
            if (row.kind === 'measurement') {
              if (!row.unit.trim() || !row.method.trim() || !['lte', 'gte', 'between'].includes(row.operator)) throw new Error('数值项目需要单位、测量方法和阈值关系。');
              Object.assign(result, { unit: row.unit.trim(), method: row.method.trim(), operator: row.operator });
              if (row.operator !== 'lte') result.minimum = acceptanceFinite(row.minimum, row.label + '最低值');
              if (row.operator !== 'gte') result.maximum = acceptanceFinite(row.maximum, row.label + '最高值');
              if (row.operator === 'between' && result.minimum > result.maximum) throw new Error('最低值不能高于最高值。');
            } return result;
          }) };
        } catch (error) { feedback(clean(error.message)); return; }
        mutation(async () => { await request('/experiments/' + idPath(experimentId) + '/acceptance-plan', { method: 'POST', body: JSON.stringify(body) }); acceptancePlanDrafts.delete(experimentId); }, '新验收标准已保存；请按当前版本记录实际观察与测量。');
      }); holder.appendChild(form);
    }; redraw(); parent.appendChild(detail);
  }
  function renderAcceptanceRecordForm(parent, report) {
    const plan = report.acceptancePlan; const target = arr(report.targets).find(item => item.id === report.selectedTargetId);
    const detail = make('details', 'advanced'); detail.appendChild(make('summary', '', '记录当前版本的实际验收结果')); const holder = make('div', 'advanced-body'); detail.appendChild(holder); parent.appendChild(detail);
    if (!plan || !plan.id || !target || !arr(plan.criteria).length || !plan.criteria.every(row => ['visual', 'measurement'].includes(row.kind))) { holder.appendChild(make('p', 'hint', '先保存完整验收标准并选择本实验的参数版本，再记录结果。')); return; }
    const experiment = state.experiment; const experimentId = experiment.id; const targetHash = target.hash; const key = experimentId + ':' + plan.id + ':' + target.id + ':' + targetHash;
    const contextCurrent = () => { const current = state.delivery.report; return state.experiment.id === experimentId && current?.acceptancePlan?.id === plan.id && current?.selectedTargetId === target.id && arr(current.targets).find(item => item.id === target.id)?.hash === targetHash; };
    if (!acceptanceRecordDrafts.has(key)) acceptanceRecordDrafts.set(key, { imageIds: [], observations: Object.create(null), notes: '', report: '' });
    const draft = acceptanceRecordDrafts.get(key); const images = [...arr(experiment.cameraFrames), ...arr(experiment.processedImages)].filter(image => {
      const scene = image.sampleId ? (arr(experiment.samples).find(sample => sample.id === image.sampleId) || {}).metadata?.scene : image.scene;
      return image.tuningHash === targetHash && scene === plan.scene;
    }); draft.imageIds = draft.imageIds.filter(id => images.some(image => image.id === id));
    holder.appendChild(make('p', 'hint', '仅引用匹配当前参数版本和场景的已归档图像。可保存部分真实结果；未填必验项继续保持缺失，不会自动补 0 或判通过。'));
    const form = make('form'); const imageControls = new Map(); const observationControls = Object.create(null); const evidence = make('fieldset', 'asset-card'); evidence.appendChild(make('legend', '', '选择本次验收的真实图像（1–8 张）'));
    images.forEach(image => { const check = input('checkbox'); check.checked = draft.imageIds.includes(image.id); check.addEventListener('change', () => {
      if (check.checked && !draft.imageIds.includes(image.id)) { if (draft.imageIds.length >= 8) { check.checked = false; feedback('一次验收最多引用 8 张图像。'); return; } draft.imageIds.push(image.id); }
      if (!check.checked) draft.imageIds = draft.imageIds.filter(id => id !== image.id);
    }); imageControls.set(image.id, check); evidence.appendChild(acceptanceCheck((image.filename || '实际图像') + ' · ' + date(image.createdAt || image.capturedAt) + ' · ' + image.id.slice(0, 8), check)); });
    if (!images.length) evidence.appendChild(make('p', 'hint', '当前参数版本和验收场景没有匹配图像；先按实际条件采图并归档。')); form.appendChild(evidence);
    plan.criteria.forEach(criterion => {
      const row = draft.observations[criterion.id] ||= { verdict: '', value: '', notes: '' }; const card = make('fieldset', 'asset-card'); card.appendChild(make('legend', '', criterion.label + (criterion.required ? ' · 必验' : ' · 可选')));
      const valueControl = criterion.kind === 'visual' ? select([['', '尚未记录结论'], ['pass', '通过'], ['fail', '未通过']], row.verdict) : acceptanceNumber(row.value, value => { row.value = value; });
      if (criterion.kind === 'visual') { valueControl.addEventListener('change', () => { row.verdict = valueControl.value; }); card.appendChild(field('观察结论', valueControl)); }
      else { card.appendChild(field('实际测量值（' + clean(criterion.unit) + '）', valueControl)); card.appendChild(make('p', 'hint', '阈值：' + (criterion.operator === 'lte' ? '≤ ' + criterion.maximum : criterion.operator === 'gte' ? '≥ ' + criterion.minimum : criterion.minimum + ' – ' + criterion.maximum) + ' ' + clean(criterion.unit) + ' · 方法：' + clean(criterion.method))); }
      const notesControl = acceptanceText(row.notes, value => { row.notes = value; }, 2000, true); observationControls[criterion.id] = { value: valueControl, notes: notesControl };
      card.appendChild(field('本项观察或测量依据', notesControl, true, criterion.kind === 'visual' ? '填写结论时必须说明实际依据。' : '测量真实性由操作者负责，系统仅按保存阈值比较。')); form.appendChild(card);
    });
    const reportControl = acceptanceText(draft.report, value => { draft.report = value; }, 16000, true); const notesControl = acceptanceText(draft.notes, value => { draft.notes = value; }, 2000, true);
    form.appendChild(field('完整测量报告（有数值结果时必填）', reportControl, true, '写明实际输入、方法和结果来源；不由系统生成测量数据。'));
    form.appendChild(field('验收说明（可选）', notesControl, true));
    const previous = arr(report.acceptanceRecords).find(record => record.id === report.quality?.recordId && record.planId === plan.id && record.candidateId === target.id && record.tuningHash === targetHash);
    if (previous) {
      const saved = make('details', 'advanced'); saved.appendChild(make('summary', '', '当前版本已保存的实际结果')); const body = make('div', 'advanced-body'); body.appendChild(make('p', 'hint', '来源：操作者记录 · 独立测量真实性未验证'));
      plan.criteria.forEach(criterion => { const row = arr(previous.observations).find(item => item.criterionId === criterion.id); body.appendChild(make('p', 'review-note', criterion.label + '：' + (!row ? '未记录' : criterion.kind === 'visual' ? row.verdict === 'pass' ? '通过（操作员记录）' : '未通过（操作员记录）' : clean(row.value) + ' ' + clean(criterion.unit)) + (row?.notes ? ' · ' + row.notes : ''))); });
      if (previous.report) body.appendChild(make('pre', 'code', previous.report)); saved.appendChild(body); holder.appendChild(saved);
      form.appendChild(button('使用当前记录继续填写', () => {
        if (!contextCurrent()) return;
        draft.imageIds = arr(previous.imageIds).filter(id => images.some(image => image.id === id)).slice(0, 8); imageControls.forEach((control, id) => { control.checked = draft.imageIds.includes(id); });
        plan.criteria.forEach(criterion => { const row = arr(previous.observations).find(item => item.criterionId === criterion.id); const value = { verdict: row?.verdict || '', value: row?.value === undefined ? '' : clean(row.value), notes: row?.notes || '' }; Object.assign(draft.observations[criterion.id], value); observationControls[criterion.id].value.value = criterion.kind === 'visual' ? value.verdict : value.value; observationControls[criterion.id].notes.value = value.notes; });
        draft.report = previous.report || ''; draft.notes = previous.notes || ''; reportControl.value = draft.report; notesControl.value = draft.notes; feedback('已将当前版本的保存记录载入草稿，请核对后补充实际结果。', true);
      }));
    }
    const save = make('button', 'btn primary', '保存实际验收记录'); save.type = 'submit'; save.disabled = state.busy || !images.length || arr(report.acceptanceRecords).length >= 64; form.appendChild(save);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (save.disabled || state.busy || !contextCurrent()) return;
      let body;
      try {
        if (!draft.imageIds.length || draft.imageIds.length > 8 || draft.imageIds.some(id => !images.some(image => image.id === id))) throw new Error('请选择 1–8 张匹配当前参数和场景的实际图像。');
        const observations = [];
        plan.criteria.forEach(criterion => {
          const row = draft.observations[criterion.id];
          if (criterion.kind === 'visual' && row.verdict) { if (!['pass', 'fail'].includes(row.verdict) || !row.notes.trim()) throw new Error(criterion.label + '需要实际观察结论与依据。'); observations.push({ criterionId: criterion.id, verdict: row.verdict, notes: row.notes.trim() }); }
          if (criterion.kind === 'measurement' && clean(row.value).trim() !== '') { if (!draft.report.trim()) throw new Error('填写数值结果时必须提供实际测量报告。'); observations.push({ criterionId: criterion.id, value: acceptanceFinite(row.value, criterion.label), ...(row.notes.trim() ? { notes: row.notes.trim() } : {}) }); }
        });
        if (!observations.length) throw new Error('至少填写一项实际观察结论或测量值；空白保持缺失。');
        body = { planId: plan.id, candidateId: target.id, imageIds: [...draft.imageIds], observations, ...(draft.report.trim() ? { report: draft.report.trim() } : {}), ...(draft.notes.trim() ? { notes: draft.notes.trim() } : {}) };
      } catch (error) { feedback(clean(error.message)); return; }
      mutation(async () => { await request('/experiments/' + idPath(experimentId) + '/acceptance-records', { method: 'POST', body: JSON.stringify(body) }); acceptanceRecordDrafts.delete(key); }, '实际验收记录已保存；未填或未通过项目仍会阻止交付，独立画质认证未完成。');
    }); holder.appendChild(form);
  }
  function renderAcceptanceForms(parent, report) { renderAcceptancePlanEditor(parent, report); renderAcceptanceRecordForm(parent, report); }
`;
