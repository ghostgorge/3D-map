<script setup>
/**
 * 配置后台的一个页签：某一类配置（地标 / 片区 / 图层 / 指标卡）的列表 + 编辑表单（+ 地图）。
 *
 * 保存规则（与 src/data/siteConfig.js 的「默认值 + 覆盖」一致）：
 *   内置项只保存「和出厂值不同的字段」—— 没改的字段以后随代码升级自动更新
 *   改回和出厂值完全一样 = 删除覆盖项（恢复默认）
 *   新增项保存全部字段
 */
import { computed, nextTick, reactive, ref, watch } from 'vue'

import MapPicker from './MapPicker.vue'
import { configApi } from '@/data-source/configApi.js'
import { ID_PATTERN, KIND_META, LANDMARK_LAYERS, SCHEMA, validateItem } from '@/data/siteConfig.js'
import { lngLatToScene, sceneToLngLat } from '@/gis/projection.js'

const props = defineProps({
  kind: { type: String, required: true },
  defaults: { type: Object, required: true }, // { landmark: [...], district: [...], ... }
  overrides: { type: Array, required: true },
  // 保存后重新拉取覆盖项（由 AdminApp 提供）
  reload: { type: Function, required: true },
})

const meta = computed(() => KIND_META[props.kind])
const schema = computed(() => SCHEMA[props.kind])
const hasMap = computed(() => props.kind === 'landmark' || props.kind === 'district')

/* ------------------------------------------------------------------ *
 * 各类的表单字段：顺序、控件、提示
 * ------------------------------------------------------------------ */
const districtOptions = computed(() => [
  { value: '', label: '按位置自动判断' },
  ...props.defaults.district.map((d) => ({ value: d.id, label: d.name })),
])
const FIELDS = computed(
  () =>
    ({
      landmark: [
        { key: 'name' },
        { key: 'en' },
        { key: 'layer', control: 'select', options: Object.entries(LANDMARK_LAYERS).map(([value, label]) => ({ value, label })), hint: '决定颜色，并随该图层的开关显隐' },
        { key: 'district', control: 'select', options: districtOptions.value, empty: null },
        { key: 'pos', control: 'pos' },
        { key: 'height', hint: '三维模型的相对高度，0.05 ~ 3' },
        { key: 'tag', hint: '如「国保 · 明洪武七年」' },
        { key: 'desc', control: 'textarea' },
        { key: 'metrics', control: 'list', hint: '详情卡里的数据项，如「今日客流 / 8,412 人」' },
      ],
      district: [
        { key: 'name' },
        { key: 'short', hint: '地图和建筑名称里用的简称' },
        { key: 'area', hint: '如「9.8 km²」' },
        { key: 'population', hint: '如「11.6 万」' },
        { key: 'intro', control: 'textarea' },
        { key: 'metrics', control: 'list', hint: '右侧栏的指标条：数值 / 满格值决定条的长度' },
      ],
      layer: [
        { key: 'name' },
        { key: 'desc' },
        { key: 'defaultOn', hint: '打开大屏时是否默认显示。不会拨动已经打开的大屏' },
        { key: 'hidden', hint: '客户没有这个模块时停用：侧栏不显示、场景里也不画，大屏立即生效' },
      ],
      card: [
        { key: 'label' },
        { key: 'key', hint: '取 /api/v1/metrics 里的哪个字段。外部系统用 PATCH /metrics 推送，见 docs/API.md' },
        { key: 'unit' },
        { key: 'digits' },
        { key: 'warn', hint: '超过（或低于）这个值显示黄色；留空 = 不提示' },
        { key: 'bad', hint: '超过（或低于）这个值显示红色；留空 = 不提示' },
        { key: 'dir', control: 'select', options: [{ value: 'high', label: '数值越大越坏' }, { value: 'low', label: '数值越小越坏' }] },
        { key: 'order', hint: '越小越靠左' },
        { key: 'hidden' },
      ],
    })[props.kind],
)

const BLANK = {
  landmark: () => ({ name: '', en: '', layer: 'tourism', district: null, pos: null, height: 0.4, tag: '', desc: '', metrics: [] }),
  card: () => ({ key: '', label: '', unit: '', digits: 0, warn: null, bad: null, dir: 'high', order: 100, hidden: false }),
}

/* ------------------------------------------------------------------ *
 * 列表：出厂值 + 覆盖项（被隐藏的内置项也列出来，便于恢复）
 * ------------------------------------------------------------------ */
const overMap = computed(() => new Map(props.overrides.filter((o) => o.kind === props.kind).map((o) => [o.id, o])))

const rows = computed(() => {
  const out = props.defaults[props.kind].map((d) => {
    const o = overMap.value.get(d.id)
    const source = !o ? 'default' : o.deleted ? 'hidden' : 'override'
    return { ...d, ...(o && !o.deleted ? o.data : {}), id: d.id, _source: source, _builtin: true }
  })
  for (const [id, o] of overMap.value) {
    if (out.some((r) => r.id === id) || o.deleted) continue
    out.push({ id, ...o.data, _source: 'custom', _builtin: false })
  }
  if (props.kind === 'card') out.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  return out
})

const SOURCE_TEXT = { default: '默认', override: '已修改', custom: '新增', hidden: '已隐藏' }
const q = ref('')
const filtered = computed(() => {
  const s = q.value.trim().toLowerCase()
  if (!s) return rows.value
  return rows.value.filter((r) => [r.id, r.name, r.label, r.short].some((v) => String(v ?? '').toLowerCase().includes(s)))
})

/* ------------------------------------------------------------------ *
 * 编辑
 * ------------------------------------------------------------------ */
const selectedId = ref(null) // null | id | '__new__'
const draft = reactive({})
const newId = ref('')
const msg = reactive({ text: '', bad: false })
const busy = ref(false)
const picking = ref(false)
const map = ref(null)

const isNew = computed(() => selectedId.value === '__new__')
const current = computed(() => rows.value.find((r) => r.id === selectedId.value) ?? null)
const factory = computed(() => props.defaults[props.kind].find((d) => d.id === selectedId.value) ?? null)

// 列表数据来自 props（Vue 响应式代理），structuredClone 复制不了代理对象，用 JSON 深拷贝
const clone = (v) => JSON.parse(JSON.stringify(v))

function fill(src) {
  for (const k of Object.keys(draft)) delete draft[k]
  for (const k of Object.keys(schema.value)) {
    const v = src?.[k]
    draft[k] = v === undefined ? emptyOf(k) : clone(v)
  }
}
function emptyOf(k) {
  const t = schema.value[k].type
  return t === 'list' ? [] : t === 'bool' ? false : t === 'str' ? (schema.value[k].nullable ? null : '') : null
}

function select(id) {
  selectedId.value = id
  msg.text = ''
  picking.value = false
  fill(current.value)
  if (props.kind === 'landmark' && current.value?.pos) nextTick(() => map.value?.focus(current.value.pos))
}
function startNew() {
  selectedId.value = '__new__'
  newId.value = ''
  msg.text = ''
  fill(BLANK[props.kind]())
  picking.value = props.kind === 'landmark'
}
watch(
  () => props.kind,
  () => {
    selectedId.value = null
    q.value = ''
  },
)

/** 与出厂值比较时，'' / null / undefined / [] 视为同一个「空」 */
const norm = (v) => (v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length) ? null : v)
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b))

/** 要保存的 data：内置项只含改动字段，新增项含全部非空字段 */
function payload() {
  const data = {}
  for (const k of Object.keys(schema.value)) {
    let v = draft[k]
    if (schema.value[k].type === 'list') v = (v ?? []).filter((it) => Object.values(it).some((x) => x !== '' && x !== null))
    if (factory.value) {
      if (!same(v, factory.value[k])) data[k] = v === '' && schema.value[k].nullable ? null : v
    } else if (norm(v) !== null || (schema.value[k].type === 'bool' && v !== undefined)) {
      data[k] = v
    }
  }
  // 内置卡的字段不能改（服务端也会拒绝）
  if (props.kind === 'card' && factory.value) delete data.key
  return data
}

const dirty = computed(() => {
  if (!selectedId.value) return false
  if (isNew.value) return true
  const base = current.value
  return Object.keys(schema.value).some((k) => !same(draft[k], base?.[k]))
})

async function save() {
  msg.text = ''
  const id = isNew.value ? newId.value.trim() : selectedId.value
  if (isNew.value) {
    if (!ID_PATTERN.test(id)) return fail('编号只能用字母、数字、- 和 _，以字母或数字开头')
    if (rows.value.some((r) => r.id === id)) return fail('编号已存在')
  }
  const data = payload()
  const bad = validateItem(props.kind, data, { isNew: !factory.value })
  if (bad) return fail(bad)

  busy.value = true
  try {
    if (factory.value && !Object.keys(data).length) {
      // 改回了出厂值：删除覆盖项
      if (overMap.value.has(id)) await configApi.reset(props.kind, id)
    } else {
      await configApi.put(props.kind, id, data)
    }
    await props.reload()
    selectedId.value = id
    msg.text = '已保存，已打开的大屏会自动更新'
    msg.bad = false
    picking.value = false
  } catch (e) {
    fail(e.message)
  } finally {
    busy.value = false
  }
}

async function resetItem() {
  if (!window.confirm(`把「${current.value.name ?? current.value.label}」恢复为出厂值？`)) return
  await run(() => configApi.reset(props.kind, selectedId.value), '已恢复默认')
  fill(current.value)
}
async function hideItem() {
  const name = current.value.name ?? current.value.label
  const ask = current.value._builtin ? `隐藏内置的「${name}」？以后可以在列表里恢复。` : `删除「${name}」？`
  if (!window.confirm(ask)) return
  const builtin = current.value._builtin
  await run(() => configApi.hide(props.kind, selectedId.value), builtin ? '已隐藏' : '已删除')
  if (!builtin) selectedId.value = null
}
async function run(fn, done) {
  busy.value = true
  msg.text = ''
  try {
    await fn()
    await props.reload()
    msg.text = done
    msg.bad = false
  } catch (e) {
    fail(e.message)
  } finally {
    busy.value = false
  }
}
function fail(text) {
  msg.text = text
  msg.bad = true
}

/* ---------------- 控件辅助 ---------------- */
const label = (k) => schema.value[k].label ?? k
const isNum = (k) => ['num', 'int'].includes(schema.value[k].type)
function setNum(k, e) {
  const raw = e.target.value
  draft[k] = raw === '' ? null : Number(raw)
}
function setSelect(f, e) {
  const v = e.target.value
  draft[f.key] = v === '' && f.empty !== undefined ? f.empty : v
}
const listFields = (k) => Object.entries(schema.value[k].item)
function addRow(k) {
  const row = Object.fromEntries(listFields(k).map(([fk, d]) => [fk, d.type === 'num' ? null : '']))
  draft[k] = [...(draft[k] ?? []), row]
}
function setListNum(row, fk, e) {
  row[fk] = e.target.value === '' ? null : Number(e.target.value)
}

/* 坐标：场景坐标 ⇄ 经纬度 */
const lngLat = computed(() => (draft.pos ? sceneToLngLat(draft.pos[0], draft.pos[1]).map((n) => n.toFixed(6)).join(', ') : ''))
const lngLatInput = ref('')
function applyLngLat() {
  const m = lngLatInput.value.split(/[,，\s]+/).map(Number)
  if (m.length !== 2 || m.some((n) => !Number.isFinite(n))) return fail('经纬度格式：经度, 纬度（高德 GCJ-02）')
  const [x, z] = lngLatToScene(m[0], m[1])
  draft.pos = [Math.round(x * 100) / 100, Math.round(z * 100) / 100]
  map.value?.focus(draft.pos)
  msg.text = ''
}
function setPos(i, e) {
  const v = Number(e.target.value)
  draft.pos = [...(draft.pos ?? [0, 0])]
  draft.pos[i] = Number.isFinite(v) ? v : 0
}
function onPick(pos) {
  draft.pos = pos
}

/* 地图数据 */
const mapLandmarks = computed(() => {
  if (props.kind !== 'landmark') return []
  return rows.value
    .filter((r) => r.pos)
    .map((r) => ({ id: r.id, name: r.name, layer: r.layer, pos: r.id === selectedId.value && draft.pos ? draft.pos : r.pos, _hidden: r._source === 'hidden' }))
})
const mapDistricts = computed(() =>
  props.defaults.district.map((d) => {
    const r = props.kind === 'district' ? rows.value.find((x) => x.id === d.id) : null
    return { ...d, short: r?.short ?? d.short }
  }),
)
function onMapSelect(id) {
  if (props.kind === 'landmark') select(id)
}
</script>

<template>
  <div class="cfg" :class="{ 'with-map': hasMap }">
    <!-- ============ 列表 ============ -->
    <div class="cfg-list">
      <div class="cfg-list-head">
        <input v-model="q" class="adm-in" placeholder="搜索名称 / 编号" />
        <button v-if="meta.canCreate" class="adm-btn" @click="startNew()">＋ 新增</button>
      </div>
      <button
        v-for="r in filtered"
        :key="r.id"
        class="cfg-row"
        :class="{ on: r.id === selectedId, hidden: r._source === 'hidden' }"
        :data-id="r.id"
        @click="select(r.id)"
      >
        <span class="nm">{{ r.name ?? r.label }}</span>
        <span class="src" :class="r._source">{{ SOURCE_TEXT[r._source] }}</span>
        <small>{{ r.id }}</small>
      </button>
    </div>

    <!-- ============ 表单 ============ -->
    <div class="cfg-form">
      <div v-if="!selectedId" class="adm-note">
        从左侧选择一条{{ meta.label }}进行修改{{ meta.canCreate ? '，或点「新增」' : '' }}。
        <template v-if="kind === 'district'">片区的范围、颜色由城市底座决定，这里只改名称和介绍、指标。</template>
      </div>

      <template v-else>
        <div class="cfg-form-head">
          <b>{{ isNew ? `新增${meta.label}` : (current?.name ?? current?.label) }}</b>
          <span v-if="current" class="src" :class="current._source">{{ SOURCE_TEXT[current._source] }}</span>
          <span class="grow" />
          <small v-if="!isNew">编号 {{ selectedId }}</small>
        </div>

        <div v-if="current?._source === 'hidden'" class="adm-note">
          这条内置{{ meta.label }}已隐藏，大屏上不显示。
          <button class="adm-btn ghost" :disabled="busy" @click="resetItem()">恢复显示</button>
        </div>

        <form v-else class="cfg-fields" @submit.prevent="save()">
          <label v-if="isNew" class="cfg-field">
            <span>编号 <i>字母、数字、- _，保存后不能改</i></span>
            <input v-model="newId" class="adm-in" name="cfg-id" placeholder="如 pier-east" />
          </label>

          <label v-for="f in FIELDS" :key="f.key" class="cfg-field" :class="'f-' + (f.control ?? schema[f.key].type)">
            <span>
              {{ label(f.key) }}
              <em v-if="factory && !same(draft[f.key], factory[f.key])" title="与出厂值不同">已改</em>
              <i v-if="f.hint">{{ f.hint }}</i>
            </span>

            <!-- 坐标 -->
            <template v-if="f.control === 'pos'">
              <div class="cfg-pos">
                <input class="adm-in" type="number" step="0.01" :value="draft.pos?.[0] ?? ''" name="pos-x" placeholder="x（东）" @input="setPos(0, $event)" />
                <input class="adm-in" type="number" step="0.01" :value="draft.pos?.[1] ?? ''" name="pos-z" placeholder="z（南）" @input="setPos(1, $event)" />
                <button type="button" class="adm-btn" :class="{ ghost: !picking }" @click="picking = !picking">
                  {{ picking ? '点选中…' : '在地图上点选' }}
                </button>
              </div>
              <div class="cfg-pos">
                <input v-model="lngLatInput" class="adm-in" :placeholder="lngLat || '或输入经纬度：115.9698, 36.4442'" @keydown.enter.prevent="applyLngLat()" />
                <button type="button" class="adm-btn ghost" @click="applyLngLat()">按经纬度定位</button>
              </div>
              <small v-if="lngLat" class="cfg-hint">高德 GCJ-02：{{ lngLat }}</small>
            </template>

            <!-- 列表 -->
            <template v-else-if="f.control === 'list'">
              <div v-for="(row, i) in draft[f.key]" :key="i" class="cfg-list-row">
                <template v-for="[fk, d] in listFields(f.key)" :key="fk">
                  <input
                    v-if="d.type === 'num'"
                    class="adm-in"
                    type="number"
                    step="any"
                    :value="row[fk] ?? ''"
                    :placeholder="{ value: '数值', max: '满格值' }[fk] ?? fk"
                    @input="setListNum(row, fk, $event)"
                  />
                  <input v-else v-model="row[fk]" class="adm-in" :placeholder="{ label: '名称', value: '值', unit: '单位' }[fk] ?? fk" />
                </template>
                <button type="button" class="cfg-x" title="删除这一项" @click="draft[f.key].splice(i, 1)">×</button>
              </div>
              <button type="button" class="adm-btn ghost cfg-add" @click="addRow(f.key)">＋ 添加一项</button>
            </template>

            <select v-else-if="f.control === 'select'" class="adm-in" :name="'cfg-' + f.key" :value="draft[f.key] ?? ''" @change="setSelect(f, $event)">
              <option v-for="o in f.options" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
            <textarea v-else-if="f.control === 'textarea'" v-model="draft[f.key]" class="adm-in" rows="4" :name="'cfg-' + f.key" />
            <input
              v-else-if="schema[f.key].type === 'bool'"
              v-model="draft[f.key]"
              type="checkbox"
              :name="'cfg-' + f.key"
              :disabled="kind === 'layer' && current?.always"
            />
            <input
              v-else-if="isNum(f.key)"
              class="adm-in"
              type="number"
              :step="schema[f.key].type === 'int' ? 1 : 'any'"
              :name="'cfg-' + f.key"
              :value="draft[f.key] ?? ''"
              @input="setNum(f.key, $event)"
            />
            <input
              v-else
              v-model="draft[f.key]"
              class="adm-in"
              :name="'cfg-' + f.key"
              :readonly="kind === 'card' && f.key === 'key' && !!factory"
            />
          </label>

          <div v-if="kind === 'layer' && current?.always" class="adm-note">基础底座图层，不能停用或默认关闭。</div>

          <div v-if="msg.text" :class="msg.bad ? 'adm-error' : 'cfg-ok'">{{ msg.text }}</div>

          <div class="cfg-btns">
            <button class="adm-btn" type="submit" :disabled="busy || !dirty">{{ busy ? '保存中…' : '保存' }}</button>
            <button v-if="current?._source === 'override'" type="button" class="adm-btn ghost" :disabled="busy" @click="resetItem()">恢复默认</button>
            <button v-if="current && meta.canDelete" type="button" class="adm-btn ghost danger" :disabled="busy" @click="hideItem()">
              {{ current._builtin ? '隐藏' : '删除' }}
            </button>
            <button type="button" class="adm-btn ghost" :disabled="busy" @click="select(isNew ? null : selectedId)">{{ isNew ? '取消' : '撤销修改' }}</button>
          </div>
        </form>
      </template>
    </div>

    <!-- ============ 地图 ============ -->
    <div v-if="hasMap" class="cfg-map">
      <MapPicker
        ref="map"
        :landmarks="mapLandmarks"
        :districts="mapDistricts"
        :selected-id="kind === 'landmark' ? selectedId : null"
        :draft-pos="kind === 'landmark' && selectedId ? draft.pos : null"
        :pickable="kind === 'landmark' && picking"
        :highlight-district="kind === 'district' ? selectedId : null"
        @pick="onPick"
        @select="onMapSelect"
      />
    </div>
  </div>
</template>

<style scoped>
.cfg {
  display: grid;
  grid-template-columns: 260px minmax(340px, 1fr);
  gap: 14px;
  height: 100%;
  min-height: 0;
}
.cfg.with-map {
  grid-template-columns: 240px minmax(360px, 440px) 1fr;
}
.cfg-list,
.cfg-form {
  min-height: 0;
  overflow: auto;
}
.cfg-list-head {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
  position: sticky;
  top: 0;
  background: var(--bg-0);
  padding-bottom: 4px;
}
.cfg-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 2px 8px;
  width: 100%;
  margin-bottom: 4px;
  padding: 7px 10px;
  font: inherit;
  text-align: left;
  color: var(--txt);
  background: rgba(0, 229, 255, 0.03);
  border: 1px solid var(--line-soft);
  cursor: pointer;
}
.cfg-row:hover {
  border-color: var(--line);
}
.cfg-row.on {
  border-color: var(--cy);
  background: rgba(0, 229, 255, 0.1);
}
.cfg-row.hidden .nm {
  text-decoration: line-through;
  opacity: 0.6;
}
.cfg-row .nm {
  font-size: 13px;
}
.cfg-row small {
  grid-column: 1 / -1;
  font-size: 11px;
  color: var(--txt-dim);
  font-family: ui-monospace, Consolas, monospace;
}
.src {
  font-size: 11px;
  padding: 0 5px;
  border: 1px solid currentColor;
  color: var(--txt-dim);
  align-self: center;
  white-space: nowrap;
}
.src.override {
  color: var(--gold);
}
.src.custom {
  color: var(--green);
}
.src.hidden {
  color: var(--red);
}
.cfg-form-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line-soft);
}
.cfg-form-head b {
  font-size: 15px;
  color: var(--txt-key);
}
.cfg-form-head small {
  font-family: ui-monospace, Consolas, monospace;
  color: var(--txt-dim);
}
.grow {
  flex: 1;
}
.cfg-field {
  display: block;
  margin-bottom: 12px;
}
.cfg-field > span {
  display: block;
  margin-bottom: 5px;
  font-size: 12px;
  color: var(--txt-dim);
}
.cfg-field > span i {
  display: block;
  font-style: normal;
  font-size: 11px;
  opacity: 0.75;
  margin-top: 2px;
}
.cfg-field > span em {
  margin-left: 6px;
  font-style: normal;
  font-size: 10px;
  color: var(--gold);
  border: 1px solid currentColor;
  padding: 0 4px;
}
.cfg-field.f-bool {
  display: flex;
  flex-direction: row-reverse;
  justify-content: flex-end;
  align-items: flex-start;
  gap: 8px;
}
.cfg-field.f-bool input {
  margin-top: 2px;
}
.cfg-pos {
  display: flex;
  gap: 6px;
  margin-bottom: 6px;
}
.cfg-pos .adm-btn {
  flex: none;
}
.cfg-hint {
  font-size: 11px;
  color: var(--txt-dim);
  font-family: ui-monospace, Consolas, monospace;
}
.cfg-list-row {
  display: flex;
  gap: 6px;
  margin-bottom: 6px;
}
.cfg-x {
  flex: none;
  width: 28px;
  font-size: 16px;
  color: var(--txt-dim);
  background: transparent;
  border: 1px solid var(--line-soft);
  cursor: pointer;
}
.cfg-x:hover {
  color: var(--red);
  border-color: var(--red);
}
.cfg-add {
  padding: 4px 10px;
  font-size: 12px;
}
.cfg-btns {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--line-soft);
}
.cfg-ok {
  margin-bottom: 8px;
  padding: 8px 10px;
  font-size: 13px;
  color: var(--green);
  background: rgba(57, 240, 195, 0.08);
  border-left: 2px solid var(--green);
}
.cfg-map {
  min-height: 0;
}
.adm-btn.danger {
  color: var(--red);
  border-color: rgba(255, 92, 122, 0.5);
}
textarea.adm-in {
  resize: vertical;
  line-height: 1.6;
}
</style>
