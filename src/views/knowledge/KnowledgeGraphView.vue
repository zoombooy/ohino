<template>
  <div class="kg-page" :class="{ 'is-embedded': embedded, 'is-governance': tab === 'governance' }">
    <header class="page-head">
      <div>
        <h1 class="page-title">{{ embedded ? t('knowledgeGraph.embeddedTitle') : t('knowledgeGraph.title') }}</h1>
        <p v-if="!embedded" class="page-desc">{{ t('knowledgeGraph.subtitle') }}</p>
      </div>
      <div class="head-actions">
        <button v-if="embedded" class="kg-btn ui-btn ui-btn--ghost" @click="$emit('back-to-files')">{{ t('knowledgeGraph.backToFiles') }}</button>
        <button class="kg-btn ui-btn ui-btn--ghost" :disabled="busy" @click="reload"><RefreshCw :size="14" :stroke-width="1.8" />{{ t('knowledgeGraph.action.refresh') }}</button>
        <button class="kg-btn ui-btn" :disabled="busy" @click="rebuild"><RotateCcw :size="14" :stroke-width="1.8" />{{ busy ? t('knowledgeGraph.action.building') : t('knowledgeGraph.action.rebuild') }}</button>
        <button class="kg-btn ui-btn ui-btn--primary" :disabled="busy" @click="exportMarkdown"><Download :size="14" :stroke-width="1.8" />{{ t('knowledgeGraph.action.export') }}</button>
      </div>
    </header>

    <div class="index-status" :class="indexStatus.state || 'ok'">
      <span class="index-dot"></span>
      <span class="index-text">{{ indexStatusText }}</span>
      <span class="index-meta"><template v-if="indexStatus.modelName">{{ indexStatus.modelName }} · </template>{{ indexStatus.indexedFiles || 0 }} {{ t('knowledgeGraph.index.files') }} / {{ indexStatus.parentDocs || 0 }} {{ t('knowledgeGraph.index.chunks') }}</span>
    </div>
    <p v-if="notice" class="kg-notice">{{ notice }}</p>

    <!-- 指标收敛为一条轻量摘要：三张同款卡并排时数值重复、观感冗余 -->
    <div class="stat-strip">
      <div class="stat-item">
        <FileText :size="15" :stroke-width="1.8" class="stat-icon" />
        <strong class="stat-value">{{ counts.all || 0 }}</strong>
        <span class="stat-label">{{ t('knowledgeGraph.stats.docs') }}</span>
      </div>
      <div class="stat-item">
        <Tags :size="15" :stroke-width="1.8" class="stat-icon" />
        <strong class="stat-value">{{ tagCount }}</strong>
        <span class="stat-label">{{ t('knowledgeGraph.stats.concepts') }}</span>
      </div>
      <div class="stat-item">
        <Layers :size="15" :stroke-width="1.8" class="stat-icon" />
        <strong class="stat-value">{{ chunkCount }}</strong>
        <span class="stat-label">{{ t('knowledgeGraph.stats.chunks') }}</span>
      </div>
    </div>

    <p v-if="error" class="kg-error">{{ t('knowledgeGraph.error', { message: error }) }}</p>

    <!-- 文档与图谱并列：左侧文档浏览，右侧知识图谱 / 治理 -->
    <div class="insight-split">
      <div class="insight-left">
    <section class="doc-explorer">
      <aside class="filter-side">
        <label class="filter-search">
          <Search :size="15" :stroke-width="1.8" class="search-icon" />
          <input v-model="keyword" class="kg-input ui-input" :placeholder="t('knowledgeGraph.search.placeholder')" />
        </label>
        <label class="mode-select">
          <select v-model="searchMode" class="kg-input ui-input" :title="t('knowledgeGraph.search.mode.hint')">
            <option value="hybrid">{{ t('knowledgeGraph.search.mode.hybrid') }}</option>
            <option value="local">{{ t('knowledgeGraph.search.mode.local') }}</option>
            <option value="global">{{ t('knowledgeGraph.search.mode.global') }}</option>
          </select>
        </label>
        <div class="filter-list">
          <button
            v-for="group in groups"
            :key="group"
            class="filter-item"
            :class="{ active: activeGroup === group, 'is-empty': group !== 'all' && !counts[group] }"
            @click="activeGroup = group"
          >
            <span class="filter-label">{{ groupLabel(group) }}</span>
            <span class="filter-count">{{ counts[group] || 0 }}</span>
          </button>
        </div>
        <div v-if="!cards.length" class="filter-foot">{{ t('knowledgeGraph.card.emptyHint') }}</div>
      </aside>

      <div class="doc-main">
        <div class="doc-grid" v-if="visibleCards.length">
          <button
            v-for="card in visibleCards"
            :key="card.id"
            class="doc-card"
            :class="{ selected: selected?.id === card.id }"
            @click="selectCard(card)"
          >
            <div class="doc-card-top">
              <span class="file-badge ui-badge" :class="card.group">{{ card.fileType }}</span>
              <span class="doc-meta">{{ card.chunkCount }} {{ t('knowledgeGraph.card.chunks', { count: card.chunkCount }).replace(/^\d+\s*/, '') }}</span>
            </div>
            <h3 class="doc-title" :title="card.title">{{ card.title }}</h3>
            <p class="doc-summary">{{ card.summary || '—' }}</p>
            <div v-if="card.tags.length" class="doc-tags">
              <span v-for="tag in card.tags.slice(0, 4)" :key="tag.id" class="doc-tag">{{ tag.name }}</span>
            </div>
            <div v-else class="doc-tags"><span class="doc-tag muted">{{ t('knowledgeGraph.card.noTags') }}</span></div>
          </button>
        </div>
        <div v-else-if="!busy" class="doc-empty">
          <FileStack :size="36" :stroke-width="1.2" class="empty-mark" />
          <h3>{{ t('knowledgeGraph.card.empty') }}</h3>
          <p>{{ t('knowledgeGraph.card.emptyHint') }}</p>
        </div>
        <div v-else class="doc-empty"><p>{{ t('knowledgeGraph.card.loading') }}</p></div>
      </div>

      <aside v-if="detail" class="doc-detail">
        <template v-if="detail">
          <div class="detail-hero">
            <button class="detail-close" title="关闭详情" @click="detail = null; selected = null"><X :size="16" :stroke-width="1.8" /></button>
            <span class="file-badge ui-badge large" :class="detail.group">{{ detail.fileType }}</span>
            <h3 :title="detail.title">{{ detail.title }}</h3>
            <p class="detail-path" :title="detail.sourcePath">{{ detail.sourcePath }}</p>
          </div>

          <div class="detail-section">
            <h4>{{ t('knowledgeGraph.detail.tags') }}</h4>
            <div v-if="detail.tags.length" class="chip-wrap">
              <span v-for="tag in detail.tags" :key="tag.id" class="kg-chip ui-chip">{{ tag.name }}</span>
            </div>
            <p v-else class="detail-none">{{ t('knowledgeGraph.detail.noTags') }}</p>
          </div>

          <div class="detail-section">
            <h4>{{ t('knowledgeGraph.detail.evidence') }}</h4>
            <button
              v-for="(item, index) in detail.evidence"
              :key="item.id || index"
              class="evidence-card"
              :title="t('knowledgeGraph.detail.openSource')"
              @click="openEvidence(item)"
            >
              <span class="evidence-snippet">{{ item.snippet || '—' }}</span>
              <span v-if="item.sourcePath" class="evidence-path"><ArrowUpRight :size="12" :stroke-width="1.8" /> {{ item.sourcePath }}</span>
            </button>
            <p v-if="!detail.evidence.length" class="detail-none">—</p>
          </div>

          <div class="detail-section">
            <h4>{{ t('knowledgeGraph.detail.factHistory') }}</h4>
            <div v-if="detail.factHistory?.length" class="fact-timeline">
              <div v-for="fact in detail.factHistory" :key="fact.id" class="fact-row" :class="fact.state">
                <span class="fact-badge">{{ fact.state === 'superseded' ? t('knowledgeGraph.detail.superseded') : t('knowledgeGraph.detail.active') }}</span>
                <span class="fact-body">{{ fact.predicate }} = {{ fact.object }}</span>
                <small>{{ fact.observedAt || fact.createdAt || '—' }}<template v-if="fact.validTo"> · {{ t('knowledgeGraph.detail.until') }} {{ fact.validTo }}</template><template v-if="fact.supersededBy"> · {{ t('knowledgeGraph.detail.replaced') }}</template></small>
              </div>
            </div>
            <p v-else class="detail-none">{{ t('knowledgeGraph.detail.noFactHistory') }}</p>
          </div>

          <div class="detail-section">
            <h4>{{ t('knowledgeGraph.detail.related') }}</h4>
            <div v-if="detail.related.length" class="related-list">
              <button v-for="item in detail.related" :key="item.id" class="related-item" @click="selectCard(item)">
                <span class="file-badge ui-badge small" :class="item.group">{{ item.fileType }}</span>
                <span class="related-name">{{ item.title }}</span>
              </button>
            </div>
            <p v-else class="detail-none">{{ t('knowledgeGraph.detail.noRelated') }}</p>
          </div>
        </template>
      </aside>
    </section>
      </div>

      <aside class="insight-right">
        <!-- tab 已是唯一标识，不再叠加同名的面板标题 -->
        <div class="pane-head">
          <nav class="kg-tabs compact">
            <button class="kg-tab" :class="{ active: tab === 'map' }" @click="tab = 'map'">{{ t('knowledgeGraph.tab.map') }}</button>
            <button class="kg-tab" :class="{ active: tab === 'graph' }" @click="tab = 'graph'">{{ t('knowledgeGraph.graph.title') }}</button>
            <button class="kg-tab" :class="{ active: tab === 'governance' }" @click="tab = 'governance'">{{ t('knowledgeGraph.tab.governance') }}</button>
          </nav>
        </div>

        <div v-show="tab === 'map'" class="map-pane">
          <template v-if="visibleTopicMap.topics.length">
            <div class="map-topline">
              <span class="map-caption">{{ t('knowledgeGraph.map.hint') }}</span>
              <span class="map-meta">{{ visibleTopicMap.stats.docCount }} · {{ visibleTopicMap.topics.length }} {{ t('knowledgeGraph.map.topics') }}</span>
            </div>
            <div class="map-filters">
              <button
                v-for="kind in mapKinds"
                :key="kind.id"
                class="map-filter"
                :class="{ active: mapKind === kind.id }"
                @click="mapKind = kind.id"
              >{{ kind.label }}</button>
            </div>
            <div class="map-area">
              <svg class="map-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <line
                  v-for="edge in mapEdges"
                  :key="edge.id"
                  :x1="edge.x1" :y1="edge.y1" :x2="edge.x2" :y2="edge.y2"
                  :class="{ muted: edge.muted, focus: edge.focus }"
                />
              </svg>
              <span
                v-for="topic in visibleTopicMap.topics"
                :key="`label-${topic.id}`"
                class="map-cluster-label"
                :style="{ left: `${topicPos(topic.id).xPct}%`, top: `${topicPos(topic.id).labelYPct}%` }"
              >{{ truncated(topic.label, 10) }}</span>
              <button
                v-for="node in mapNodes"
                :key="node.id"
                type="button"
                class="map-node"
                :class="{ dim: node.dim, hover: hoverNode === node.id }"
                :style="{
                  left: `${node.xPct}%`,
                  top: `${node.yPct}%`,
                  width: `${node.size}px`,
                  height: `${node.size}px`,
                  background: node.color
                }"
                :aria-label="node.title"
                @mouseenter="onNodeHover(node.id)"
                @mouseleave="onNodeHover(null)"
                @focus="onNodeHover(node.id)"
                @blur="onNodeHover(null)"
                @click="onMapDocClick(node.doc)"
              ><title>{{ node.title }}</title></button>
              <div
                v-if="hoveredNode"
                class="map-preview"
                :style="{
                  left: `min(calc(${hoveredNode.xPct}% + 14px), calc(100% - 232px))`,
                  top: `min(calc(${hoveredNode.yPct}% + 12px), calc(100% - 96px))`
                }"
              >
                <small>{{ hoveredNode.kindLabel }} · {{ hoveredNode.topicLabel }}</small>
                <p>{{ hoveredNode.title }}</p>
                <small>{{ hoveredNode.neighbors.length }} {{ t('knowledgeGraph.map.relations') }}</small>
              </div>
            </div>
            <div class="replay-row">
              <span>{{ t('knowledgeGraph.map.replay') }}</span>
              <div class="replay-steps">
                <button
                  v-for="(step, index) in timeline"
                  :key="step.key"
                  class="replay-step"
                  :class="{ active: activeReplayIndex === index }"
                  @click="onReplayIndex(index)"
                >{{ step.label }}</button>
              </div>
              <span class="replay-label">{{ timeline[activeReplayIndex]?.label }}</span>
            </div>
          </template>
          <div v-else class="graph-empty">
            <Network :size="36" :stroke-width="1.2" class="empty-mark" />
            <p>{{ t('knowledgeGraph.map.empty') }}</p>
          </div>
        </div>

        <div v-show="tab === 'graph'" class="graph-pane">
          <!-- 视图切换 + 配色工具条：3D 星图为主，保留原平面图谱作为降级 -->
          <div class="star-toolbar">
            <div class="star-view-switch">
              <button class="star-switch" :class="{ active: graphView === 'star' }" @click="graphView = 'star'">{{ t('knowledgeGraph.star.view3d') }}</button>
              <button class="star-switch" :class="{ active: graphView === 'flat' }" @click="graphView = 'flat'">{{ t('knowledgeGraph.star.viewFlat') }}</button>
            </div>
            <div v-if="graphView === 'star'" class="star-palette-bar">
              <button
                v-for="id in ['a', 'b', 'c']"
                :key="id"
                class="star-scheme"
                :class="{ active: starSchemeId === id }"
                :title="t('knowledgeGraph.star.scheme', { name: starSchemeLabel })"
                @click="onStarScheme(id)"
              ><i :style="{ background: starPaletteColors.pdf }"></i>{{ id.toUpperCase() }}</button>
              <button class="star-scheme lab" :class="{ active: showPaletteLab }" :title="t('knowledgeGraph.star.paletteLab')" @click="showPaletteLab = !showPaletteLab"><Palette :size="13" /></button>
            </div>
            <span class="star-graph-meta">{{ starNodes.length }} {{ t('knowledgeGraph.stats.docs') }} · {{ starEdges.length }} {{ t('knowledgeGraph.map.relations') }}</span>
          </div>

          <!-- 调色盘：改 6 类文档色 + 选中色，实时预览 -->
          <div v-if="graphView === 'star' && showPaletteLab" class="palette-lab">
            <div class="palette-lab-head">
              <strong>{{ t('knowledgeGraph.star.paletteLab') }}</strong>
              <span>{{ t('knowledgeGraph.star.paletteHint') }}</span>
            </div>
            <div class="palette-grid">
              <label v-for="item in starTypes" :key="item.id" class="palette-field">
                <input type="color" :value="starDraft.colors[item.id]" @input="palette.updateDraftColor(item.id, $event.target.value); colorVersion++" />
                <span>{{ item.label }}</span>
              </label>
              <label class="palette-field">
                <input type="color" :value="starDraft.selection" @input="palette.updateDraftColor('selection', $event.target.value); colorVersion++" />
                <span>{{ t('knowledgeGraph.star.selection') }}</span>
              </label>
            </div>
            <div class="palette-actions">
              <button class="kg-btn ui-btn ui-btn--sm ui-btn--primary" :disabled="!starDraftDirty" @click="onSavePalette">{{ t('knowledgeGraph.star.savePalette') }}</button>
              <button class="kg-btn ui-btn ui-btn--sm ui-btn--ghost" @click="onResetPalette">{{ t('knowledgeGraph.star.resetPalette') }}</button>
              <button class="kg-btn ui-btn ui-btn--sm ui-btn--ghost" @click="palette.resetDraft()">{{ t('knowledgeGraph.star.cancelPalette') }}</button>
            </div>
            <label class="palette-cohesion">
              <span>{{ t('knowledgeGraph.star.cohesion') }}</span>
              <input type="range" min="0" max="4" step="0.1" v-model.number="starCohesion" />
              <em>{{ starCohesion.toFixed(1) }}</em>
            </label>
          </div>

          <template v-if="graphView === 'star' && starNodes.length">
            <div class="star-stage">
              <StarMap3D
                :nodes="starNodes"
                :edges="starEdges"
                :positions="starPositions"
                :radius="starRadius"
                :color-of="starColorOf"
                :selection-color="starSelectionColor"
                :color-version="colorVersion"
                :cohesion="starCohesion"
                @node-click="onStarNodeClick"
              >
                <template #empty><p class="graph-empty-text">{{ t('knowledgeGraph.star.empty') }}</p></template>
              </StarMap3D>
            </div>
            <p class="graph-hint star-hint">{{ t('knowledgeGraph.star.hint') }}</p>
          </template>

          <template v-else-if="graphView === 'flat' && graphModel.nodes.length">
            <p class="graph-hint">{{ t('knowledgeGraph.graph.hint') }}</p>
            <svg class="graph-svg" viewBox="0 0 560 460" role="img" aria-label="document knowledge graph">
              <g class="graph-edges">
                <line
                  v-for="edge in graphModel.edges"
                  :key="edge.id"
                  :x1="pos(edge.fromId).x" :y1="pos(edge.fromId).y"
                  :x2="pos(edge.toId).x" :y2="pos(edge.toId).y"
                  :class="{ muted: selectedConcept && edge.toId !== selectedConcept }"
                />
              </g>
              <g class="graph-nodes">
                <g
                  v-for="node in graphModel.nodes"
                  :key="node.id"
                  class="graph-node"
                  :class="[node.kind, { active: node.id === selectedConcept || node.id === selected?.id }]"
                  @click="onGraphNodeClick(node)"
                >
                  <template v-if="node.kind === 'concept'">
                    <circle :cx="pos(node.id).x" :cy="pos(node.id).y" r="17" />
                    <text class="concept-text" :x="pos(node.id).x" :y="pos(node.id).y + 31" text-anchor="middle">{{ truncated(node.label, 8) }}</text>
                  </template>
                  <template v-else>
                    <rect :x="pos(node.id).x - 48" :y="pos(node.id).y - 12" width="96" height="24" rx="7" />
                    <text class="doc-text" :x="pos(node.id).x" :y="pos(node.id).y + 4" text-anchor="middle">{{ truncated(node.label, 12) }}</text>
                  </template>
                </g>
              </g>
            </svg>
            <div class="graph-legend">
              <span><i class="legend-shape concept"></i>{{ t('knowledgeGraph.graph.concepts') }} {{ tagCount }}</span>
              <span><i class="legend-shape document"></i>{{ t('knowledgeGraph.graph.documents') }} {{ counts.all || 0 }}</span>
              <button v-if="selectedConcept" class="kg-btn ui-btn ui-btn--sm ui-btn--ghost" @click="selectedConcept = null"><X :size="12" :stroke-width="1.8" />清除筛选</button>
            </div>
          </template>
          <div v-else class="graph-empty">
            <Network :size="36" :stroke-width="1.2" class="empty-mark" />
            <p>{{ graphView === 'star' ? t('knowledgeGraph.star.empty') : t('knowledgeGraph.graph.empty') }}</p>
          </div>
        </div>

        <section v-show="tab === 'governance'" class="gov-section">
      <div class="gov-grid">
        <div class="gov-column">
          <article class="gov-card">
            <div class="gov-card-head">
              <div><h3>{{ t('knowledgeGraph.governance.status') }}</h3><p>{{ t('knowledgeGraph.governance.hint') }}</p></div>
              <button class="kg-btn ui-btn ui-btn--primary" :disabled="busy" @click="detectConflicts">{{ busy ? t('knowledgeGraph.governance.detecting') : t('knowledgeGraph.governance.detect') }}</button>
            </div>
            <div class="gov-stats">
              <div><strong>{{ govStatus.facts || 0 }}</strong><span>{{ t('knowledgeGraph.stats.facts') }}</span></div>
              <div><strong class="alert">{{ govStatus.openConflicts || 0 }}</strong><span>{{ t('knowledgeGraph.governance.openConflicts') }}</span></div>
              <div><strong>{{ govStatus.reviews || 0 }}</strong><span>{{ t('knowledgeGraph.governance.reviews') }}</span></div>
              <div><strong>{{ govStatus.decisions || 0 }}</strong><span>{{ t('knowledgeGraph.governance.decisions') }}</span></div>
            </div>
            <p v-if="detectResult" class="gov-notice">{{ t('knowledgeGraph.governance.detected', detectResult) }}</p>
          </article>

          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.conflicts') }}</h3>
            <div v-if="!govData.conflicts?.length" class="gov-empty">{{ t('knowledgeGraph.governance.noConflicts') }}</div>
            <div v-for="conflict in govData.conflicts" :key="conflict.id" class="conflict-card">
              <div class="conflict-top">
                <strong>{{ conflict.summary || conflict.id }}</strong>
                <span class="gov-badge" :class="conflict.status">{{ conflict.status }}</span>
              </div>
              <p class="conflict-meta">{{ conflict.conflictType }} · {{ conflict.predicate }}</p>
              <div v-if="conflict.status === 'open'" class="conflict-actions">
                <button class="kg-btn ui-btn ui-btn--sm" @click="review(conflict, 'accept_a')">{{ t('knowledgeGraph.governance.acceptA') }}</button>
                <button class="kg-btn ui-btn ui-btn--sm" @click="review(conflict, 'accept_b')">{{ t('knowledgeGraph.governance.acceptB') }}</button>
                <button class="kg-btn ui-btn ui-btn--sm ui-btn--ghost" @click="review(conflict, 'dismiss')">{{ t('knowledgeGraph.governance.dismiss') }}</button>
              </div>
            </div>
          </article>

          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.ledger') }}</h3>
            <div v-if="!govData.decisions?.length" class="gov-empty">{{ t('knowledgeGraph.governance.noDecisions') }}</div>
            <div v-for="decision in govData.decisions" :key="decision.id" class="ledger-row">
              <span class="gov-badge">{{ decision.action }}</span>
              <span class="ledger-target">{{ decision.targetType }} / {{ decision.targetId }}</span>
              <small>{{ decision.rationale || decision.actor }}</small>
            </div>
          </article>
        </div>

        <div class="gov-column">
          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.factForm') }}</h3>
            <div class="form-grid">
              <label>{{ t('knowledgeGraph.governance.subjectId') }}<input v-model="factForm.subjectId" class="kg-input ui-input" /></label>
              <label>{{ t('knowledgeGraph.governance.predicate') }}<input v-model="factForm.predicate" class="kg-input ui-input" placeholder="maps_to" /></label>
              <label>{{ t('knowledgeGraph.governance.object') }}<input v-model="factForm.object" class="kg-input ui-input" /></label>
              <label>{{ t('knowledgeGraph.governance.validFrom') }}<input v-model="factForm.validFrom" class="kg-input ui-input" placeholder="2026-12-04T00:00:00Z" /></label>
              <label class="span-2">{{ t('knowledgeGraph.governance.rationale') }}<input v-model="factForm.rationale" class="kg-input ui-input" /></label>
            </div>
            <button class="kg-btn ui-btn ui-btn--primary" :disabled="busy" @click="recordFact">{{ t('knowledgeGraph.governance.recordFact') }}</button>
          </article>

          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.merge') }}</h3>
            <div class="form-grid">
              <label class="span-2">{{ t('knowledgeGraph.governance.sourceIds') }}<input v-model="mergeForm.sourceIds" class="kg-input ui-input" /></label>
              <label class="span-2">{{ t('knowledgeGraph.governance.targetId') }}<input v-model="mergeForm.targetId" class="kg-input ui-input" /></label>
              <label class="span-2">{{ t('knowledgeGraph.governance.rationale') }}<input v-model="mergeForm.rationale" class="kg-input ui-input" /></label>
            </div>
            <button class="kg-btn ui-btn" :disabled="busy" @click="mergeEntities">{{ t('knowledgeGraph.governance.mergeButton') }}</button>
            <p class="gov-hint">{{ t('knowledgeGraph.governance.noPermission') }}</p>
          </article>

          <article class="gov-card">
            <h3>{{ t('knowledgeGraph.governance.facts') }}</h3>
            <div v-if="!govData.facts?.length" class="gov-empty">{{ t('knowledgeGraph.governance.noFacts') }}</div>
            <div v-for="fact in govData.facts" :key="fact.id" class="ledger-row">
              <span class="gov-badge info">事实</span>
              <span class="ledger-target"><strong>{{ fact.subjectId }}</strong> {{ fact.predicate }} = {{ fact.object }}</span>
              <small>observed {{ fact.observedAt }}</small>
            </div>
          </article>
        </div>
      </div>
    </section>
      </aside>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { electronService } from '@/services/electron'
import { buildDocumentGraph } from '../../../src-electron/knowledge-graph/document-cards.js'
import { radialLayout } from '../../../src-electron/knowledge-graph/layout.js'
import { layoutSphere } from '../../../src-electron/knowledge-graph/sphereLayout.js'
import { buildStarGraph } from '../../../src-electron/knowledge-graph/graph-density.js'
import StarMap3D from './components/StarMap3D.vue'
import { useStarPalette } from './composables/useStarPalette.js'
import {
  buildTopicMap,
  topicTimeline,
  topicSnapshot,
  layoutTopicMap
} from '../../../src-electron/knowledge-graph/topic-map.js'
import {
  FileText, Tags, Layers, Search, FileStack, Network, X, ArrowUpRight,
  RefreshCw, RotateCcw, Download, Palette
} from 'lucide-vue-next'

const { t } = useI18n()
const router = useRouter()

// 作为「知识库」页面内的洞察视图嵌入时，隐藏独立页面标题并提供返回入口
defineProps({ embedded: { type: Boolean, default: false } })
defineEmits(['back-to-files'])

const tab = ref('map')
const graphView = ref('star')
const busy = ref(false)
const error = ref('')
const keyword = ref('')
const activeGroup = ref('all')
const searchMode = ref('hybrid')
const indexStatus = ref({})
const notice = ref('')
const cards = ref([])
const counts = ref({})
const selected = ref(null)
const detail = ref(null)
const selectedConcept = ref(null)
const replayIndex = ref(null)
const hoverNode = ref(null)
const mapKind = ref('all')
const groups = ['all', 'pdf', 'word', 'sheet', 'slide', 'text', 'other']

const govStatus = ref({})
const govData = reactive({ conflicts: [], facts: [], decisions: [], reviews: [], context: '' })
const detectResult = ref(null)
const factForm = reactive({ subjectId: '', predicate: 'maps_to', object: '', validFrom: '', rationale: '' })
const mergeForm = reactive({ sourceIds: '', targetId: '', rationale: '' })

const visibleCards = computed(() => {
  let list = cards.value
  if (selectedConcept.value) {
    list = list.filter(card => (card.tags || []).some(tag => tag.id === selectedConcept.value))
  }
  return list
})
const tagCount = computed(() => new Set(cards.value.flatMap(card => card.tags.map(tag => tag.id))).size)
const chunkCount = computed(() => cards.value.reduce((sum, card) => sum + (card.chunkCount || 0), 0))
const groupLabel = id => t(`knowledgeGraph.filter.${id || 'all'}`)
const indexStatusText = computed(() => t(`knowledgeGraph.index.${indexStatus.value.state || 'ok'}`))

// 图谱只由文档卡片派生，不读取问数元数据
const graphModel = computed(() => {
  const graph = buildDocumentGraph(cards.value)
  const positions = radialLayout(graph.nodes, graph.edges, { width: 560, height: 460 })
  return { ...graph, positions }
})
const pos = id => graphModel.value.positions.get(id) || { x: 280, y: 230 }

// ---------- 3D 知识星图 ----------
// 以文档互链（共享概念）为边，球面铺满布局，默认降密只画主干。
const starCohesion = ref(0)
const colorVersion = ref(0)
const showPaletteLab = ref(false)
const palette = useStarPalette(() => { colorVersion.value += 1 })
// 模板里对 composable 返回的 ref 解包成顶层别名，避免满屏 .value
const starSchemeId = computed(() => palette.schemeId.value)
const starSchemeLabel = computed(() => palette.schemeLabel.value)
const starPaletteColors = computed(() => palette.palette.value.colors)
const starSelectionColor = computed(() => palette.palette.value.selection)
const starTypes = palette.types
const starDraft = palette.draft
const starDraftDirty = computed(() => palette.draftDirty.value)
// 调色盘打开时用草稿色实时预览，否则用已保存方案
const starColorOf = computed(() => {
  if (showPaletteLab.value) {
    return type => {
      const key = ['pdf', 'word', 'sheet', 'slide', 'text', 'other'].includes(type) ? type : 'other'
      return starDraft.colors[key] || starDraft.colors.other
    }
  }
  return palette.colorFor
})
const starGraph = computed(() => buildStarGraph(cards.value))
const starLayout = computed(() => layoutSphere({
  nodes: starGraph.value.nodes.map(node => ({ id: node.id, type: node.type })),
  edges: starGraph.value.visibleEdges,
  cohesion: starCohesion.value
}))
const starNodes = computed(() => starGraph.value.nodes)
// visibleEdges 已降密；layout 用同一批边，保证连线与布局一致
const starEdges = computed(() => starGraph.value.visibleEdges)
const starPositions = computed(() => starLayout.value.positions)
const starRadius = computed(() => starLayout.value.radius)

function onStarNodeClick(node) {
  const card = cards.value.find(item => item.id === node?.id)
  if (card) selectCard(card)
}
function onStarScheme(id) {
  palette.setScheme(id)
}
function onSavePalette() {
  palette.saveCustom()
  colorVersion.value += 1
  showPaletteLab.value = false
}
function onResetPalette() {
  palette.clearCustom()
  colorVersion.value += 1
}

// 主题地图：概念共现自动聚类，回放只过滤文档、不重算聚类，保证主题稳定。
// 画法对齐 Tau 的知识地图——一张连续纸面，主题只是淡墨文字标签，内容按类型分点径散布，
// 悬停只留下相邻节点并弹出预览；不做格子、不做大圆气泡。
const MAP_WIDTH = 640
const MAP_HEIGHT = 460
const MAP_COLORS = ['#61795f', '#5c7d99', '#8a7aa6', '#a05236', '#527f63', '#4d6f9e', '#8a6f4e', '#6b6a94']
const mapKinds = [
  { id: 'all', label: '全部' },
  { id: 'word', label: 'Word' },
  { id: 'pdf', label: 'PDF' },
  { id: 'text', label: '文本' },
  { id: 'sheet', label: '表格' },
  { id: 'slide', label: '演示' }
]
const KIND_SIZE = { pdf: 15, word: 15, sheet: 13, slide: 13, text: 11, other: 11 }

const topicMap = computed(() => buildTopicMap(cards.value))
const timeline = computed(() => topicTimeline(topicMap.value))
const activeReplayIndex = computed(() => replayIndex.value ?? Math.max(0, timeline.value.length - 1))
const visibleTopicMap = computed(() => {
  const step = timeline.value[activeReplayIndex.value]
  return topicSnapshot(topicMap.value, step?.until || null)
})
const topicLayout = computed(() => layoutTopicMap(visibleTopicMap.value, { width: MAP_WIDTH, height: MAP_HEIGHT }))
const topicPos = id => {
  const p = topicLayout.value.topics.get(id) || { x: 0, y: 0, labelY: 0 }
  return { ...p, xPct: p.x / MAP_WIDTH * 100, yPct: p.y / MAP_HEIGHT * 100, labelYPct: p.labelY / MAP_HEIGHT * 100 }
}

// 节点：按文档类型分点径，按所属主题分色（同一屏并列色板来自固定 token 序列）
const mapNodes = computed(() => {
  const byId = new Map()
  for (const [topicIndex, topic] of visibleTopicMap.value.topics.entries()) {
    for (const doc of topic.docs || []) {
      const p = topicLayout.value.docs.get(doc.id)
      if (!p) continue
      const card = cards.value.find(item => item.id === doc.id)
      const group = card?.group || 'other'
      byId.set(doc.id, {
        id: doc.id,
        doc,
        title: doc.title,
        kind: group,
        kindLabel: groupLabel(group),
        topicLabel: topic.label,
        color: MAP_COLORS[topicIndex % MAP_COLORS.length],
        size: KIND_SIZE[group] || 11,
        xPct: p.x / MAP_WIDTH * 100,
        yPct: p.y / MAP_HEIGHT * 100,
        neighbors: []
      })
    }
  }
  // 连线：同主题文档连到首节点，跨主题按主题连线连代表文档
  const connect = (a, b) => {
    const left = byId.get(a), right = byId.get(b)
    if (!left || !right) return
    left.neighbors.push(b)
    right.neighbors.push(a)
  }
  for (const topic of visibleTopicMap.value.topics) {
    const ids = (topic.docs || []).map(doc => doc.id)
    for (let i = 1; i < ids.length; i += 1) connect(ids[0], ids[i])
  }
  for (const link of visibleTopicMap.value.links) {
    const from = visibleTopicMap.value.topics.find(item => item.id === link.fromId)
    const to = visibleTopicMap.value.topics.find(item => item.id === link.toId)
    if (from?.docs?.[0] && to?.docs?.[0]) connect(from.docs[0].id, to.docs[0].id)
  }
  const neighbors = hoverNode.value
    ? new Set([hoverNode.value, ...(byId.get(hoverNode.value)?.neighbors || [])])
    : null
  for (const node of byId.values()) {
    node.dim = (mapKind.value !== 'all' && node.kind !== mapKind.value)
      || Boolean(neighbors && !neighbors.has(node.id))
  }
  return [...byId.values()]
})

const mapEdges = computed(() => {
  const seen = new Set()
  const edges = []
  for (const node of mapNodes.value) {
    for (const otherId of node.neighbors) {
      const key = node.id < otherId ? `${node.id}|${otherId}` : `${otherId}|${node.id}`
      if (seen.has(key)) continue
      seen.add(key)
      const other = mapNodes.value.find(item => item.id === otherId)
      if (!other) continue
      const focus = hoverNode.value === node.id || hoverNode.value === otherId
      const active = hoverNode.value && node.neighbors.includes(hoverNode.value) && other.neighbors.includes(hoverNode.value)
      edges.push({
        id: key,
        x1: node.xPct, y1: node.yPct, x2: other.xPct, y2: other.yPct,
        focus: Boolean(focus && active),
        muted: Boolean(hoverNode.value && !focus)
      })
    }
  }
  return edges
})
const hoveredNode = computed(() => mapNodes.value.find(node => node.id === hoverNode.value) || null)
function onNodeHover(id) {
  hoverNode.value = id
}
function onMapDocClick(doc) {
  const card = cards.value.find(item => item.id === doc.id)
  if (card) selectCard(card)
}
function onReplayIndex(index) {
  replayIndex.value = index >= timeline.value.length - 1 ? null : index
  hoverNode.value = null
}

const truncated = (label, max) => {
  const text = String(label || '')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
function onGraphNodeClick(node) {
  if (node.kind === 'concept') {
    selectedConcept.value = selectedConcept.value === node.id ? null : node.id
    return
  }
  const card = cards.value.find(item => item.id === node.id)
  if (card) selectCard(card)
}

let queryTimer = 0
async function loadDocs() {
  busy.value = true
  error.value = ''
  try {
    const response = await electronService.invoke('knowledge_docs_list', {
      keyword: keyword.value.trim(),
      group: activeGroup.value,
      mode: searchMode.value,
      limit: 200
    })
    if (!response?.success) throw new Error(response?.error || 'no response')
    cards.value = response.result?.cards || []
    counts.value = response.result?.counts || {}
    if (selected.value) {
      const refreshed = cards.value.find(card => card.id === selected.value.id)
      if (refreshed) await selectCard(refreshed, false)
    }
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

async function selectCard(card, loadDetail = true) {
  selected.value = card
  if (!loadDetail) return
  detail.value = { ...card, evidence: card.evidence || [], related: [] }
  try {
    const response = await electronService.invoke('knowledge_docs_detail', {
      nodeId: card.nodeId,
      sourcePath: card.sourcePath
    })
    if (response?.success && response.result) detail.value = response.result
  } catch (_e) {
    // 详情加载失败时保留卡片自带的摘要与证据
  }
}

function reload() {
  keyword.value = ''
  activeGroup.value = 'all'
  selected.value = null
  detail.value = null
  selectedConcept.value = null
  hoverNode.value = null
  replayIndex.value = null
  notice.value = ''
  loadIndexStatus()
  return loadDocs()
}

/** 索引状态：把原本静默的 embedding 模型变更清理行为摊开显示 */
async function loadIndexStatus() {
  try {
    const response = await electronService.invoke('rag_index_status')
    if (response?.success) indexStatus.value = response.result || {}
  } catch (_e) { /* 状态条是可选信息，失败不阻塞主视图 */ }
}

/** 导出为可带走的双链 Markdown，落盘位置由用户选择 */
async function exportMarkdown() {
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    const response = await electronService.invoke('knowledge_docs_export', {})
    if (!response?.success) throw new Error(response?.error || 'export failed')
    if (!response.canceled) notice.value = t('knowledgeGraph.notice.exported', { path: response.filePath })
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

/** 证据点回原文：跳到内置文件查看器并带上路径 */
function openEvidence(item) {
  const sourcePath = item?.sourcePath || detail.value?.sourcePath
  if (!sourcePath) return
  const name = String(sourcePath).split(/[\\/]/).pop() || '文档'
  const type = String(name).includes('.') ? String(name).split('.').pop().toLowerCase() : 'unknown'
  router.push({ path: '/file-viewer', query: { path: sourcePath, name, type } })
}

watch([keyword, activeGroup, searchMode], () => {
  window.clearTimeout(queryTimer)
  queryTimer = window.setTimeout(loadDocs, 220)
})

async function rebuild() {
  if (!window.confirm(t('knowledgeGraph.action.confirmRebuild'))) return
  busy.value = true
  error.value = ''
  try {
    const response = await electronService.invoke('knowledge_graph_rebuild', { maxDocs: 300 })
    if (!response?.success) throw new Error(response?.error || 'rebuild failed')
    await loadDocs()
    await loadGovernance()
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

// ---------- 治理面板 ----------
async function loadGovernance() {
  try {
    const [status, query] = await Promise.all([
      electronService.invoke('kg_governance_status'),
      electronService.invoke('kg_governance_query', { limit: 50 })
    ])
    if (status?.success) govStatus.value = status.result || {}
    if (query?.success) Object.assign(govData, query.result || {})
  } catch (e) {
    error.value = e.message
  }
}

async function detectConflicts() {
  busy.value = true
  try {
    const response = await electronService.invoke('kg_governance_detect', {})
    if (response?.success) {
      detectResult.value = response.result
      await loadGovernance()
    }
  } finally {
    busy.value = false
  }
}

async function review(conflict, decision) {
  if (!window.confirm(t('knowledgeGraph.governance.confirmReview'))) return
  busy.value = true
  try {
    await electronService.invoke('kg_governance_review', { conflictId: conflict.id, decision })
    await loadGovernance()
  } finally {
    busy.value = false
  }
}

async function recordFact() {
  if (!factForm.subjectId || !factForm.predicate || !factForm.object) return
  busy.value = true
  try {
    await electronService.invoke('kg_governance_record_fact', { ...factForm })
    factForm.object = ''
    factForm.rationale = ''
    await loadGovernance()
  } finally {
    busy.value = false
  }
}

async function mergeEntities() {
  if (!mergeForm.targetId || !mergeForm.sourceIds) return
  if (!window.confirm(t('knowledgeGraph.governance.confirmMerge'))) return
  busy.value = true
  try {
    await electronService.invoke('kg_governance_merge', {
      sourceIds: mergeForm.sourceIds.split(',').map(item => item.trim()).filter(Boolean),
      targetId: mergeForm.targetId,
      rationale: mergeForm.rationale
    })
    mergeForm.sourceIds = ''
    await Promise.all([loadGovernance(), loadDocs()])
  } finally {
    busy.value = false
  }
}

watch(tab, value => { if (value === 'governance') loadGovernance() })

onMounted(() => {
  loadDocs()
  loadGovernance()
  loadIndexStatus()
})
</script>

<style scoped>
.kg-page { padding: 28px 32px 48px; height: 100%; overflow-y: auto; box-sizing: border-box; color: var(--text-primary); }
.kg-page.is-embedded { padding: 22px 28px 32px; }
.kg-page.is-embedded .page-head { align-items: center; margin-bottom: 16px; }
.kg-page.is-embedded .page-title { font-size: 18px; margin: 0; }
.kg-page.is-embedded { display: flex; flex-direction: column; overflow: hidden; }

/* 文档与图谱并列 */
.insight-split { display: grid; grid-template-columns: minmax(340px, 1.05fr) minmax(320px, 0.95fr); gap: var(--sp-4); flex: 1; min-height: 0; }
.insight-left, .insight-right { min-width: 0; min-height: 0; position: relative; }
.insight-left { display: flex; flex-direction: column; }
.insight-left .doc-explorer { display: flex; flex-direction: column; gap: var(--sp-3); height: 100%; min-height: 0; }
.insight-left .filter-side { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 12px; }
.insight-left .filter-search { flex: 1; min-width: 180px; margin-bottom: 0; }
.insight-left .filter-list { display: flex; flex-direction: row; flex-wrap: wrap; gap: 6px; flex: 1; justify-content: flex-end; }
.insight-left .filter-foot { display: none; }
.insight-left .filter-item { padding: 5px 9px; white-space: nowrap; }
.insight-left .doc-main { flex: 1; min-height: 0; overflow-y: auto; padding-right: 4px; }
.insight-left .doc-grid { grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); }
.insight-left .doc-detail { position: absolute; inset: 0 0 0 auto; width: min(360px, 78%); z-index: 5; box-shadow: var(--shadow-md); }
.detail-close { position: absolute; top: 8px; right: 10px; border: none; background: transparent; color: var(--text-tertiary); line-height: 1; cursor: pointer; padding: 2px; }
.detail-close:hover { color: var(--text-primary); }

.insight-right { border: 1px solid var(--border-color); border-radius: var(--radius-md); background: var(--bg-surface); display: flex; flex-direction: column; overflow: hidden; box-shadow: var(--shadow-xs); }
.pane-head { display: flex; align-items: center; justify-content: flex-start; padding: 6px 14px 0; border-bottom: 1px solid var(--border-color); }
.kg-tabs.compact { margin: 0; border-bottom: none; }
.graph-pane { flex: 1; min-height: 0; overflow: auto; padding: var(--sp-3) var(--sp-4) var(--sp-4); }
.graph-hint { font-size: var(--fs-xs); color: var(--text-tertiary); margin: 0 0 var(--sp-2); }
.graph-svg { width: 100%; max-height: 460px; display: block; }
.graph-edges line { stroke: var(--border-strong); stroke-width: 1.4; }
.graph-edges line.muted { opacity: .12; }
.graph-node { cursor: pointer; }
.graph-node circle { fill: var(--bg-surface); stroke: var(--accent-color); stroke-width: 2; transition: fill var(--dur-fast) var(--ease-standard); }
.graph-node.concept.active circle { fill: var(--accent-color); }
.graph-node rect { fill: var(--bg-sunken); stroke: var(--border-strong); stroke-width: 1.2; }
.graph-node.document.active rect { stroke: var(--accent-color); stroke-width: 2; }
.graph-node text { font-size: var(--fs-xs); fill: var(--text-secondary); pointer-events: none; paint-order: stroke; stroke: var(--bg-surface); stroke-width: 3px; stroke-linejoin: round; }
.graph-node.concept text { font-weight: var(--fw-semibold); fill: var(--text-primary); }
/* 图例形状与 SVG 节点一致：概念=空心圆，文档=描边圆角矩形；字阶与节点标签对齐 */
.graph-legend { display: flex; align-items: center; gap: var(--sp-4); flex-wrap: wrap; margin-top: var(--sp-2); font-size: var(--fs-xs); color: var(--text-secondary); }
.graph-legend > span { display: inline-flex; align-items: center; gap: 6px; }
.legend-shape { display: inline-block; flex: none; }
.legend-shape.concept { width: 11px; height: 11px; border-radius: 50%; border: 2px solid var(--accent-color); background: var(--bg-surface); }
.legend-shape.document { width: 14px; height: 9px; border-radius: 2px; border: 1.2px solid var(--border-strong); background: var(--bg-sunken); }

/* ---------- 3D 星图 ---------- */
.star-toolbar { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; margin-bottom: var(--sp-2); }
.star-view-switch { display: inline-flex; padding: 2px; gap: 2px; border: 1px solid var(--border-color); border-radius: var(--radius-pill); }
.star-switch { height: 24px; padding: 0 11px; border: none; border-radius: var(--radius-pill); background: transparent; color: var(--text-secondary); font-size: var(--fs-xs); cursor: pointer; }
.star-switch.active { background: var(--accent-color); color: #fff; }
.star-palette-bar { display: inline-flex; align-items: center; gap: 4px; }
.star-scheme { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 8px; border: 1px solid var(--border-color); border-radius: var(--radius-sm); background: transparent; color: var(--text-secondary); font-size: var(--fs-2xs); cursor: pointer; }
.star-scheme:hover { border-color: var(--accent-color); }
.star-scheme.active { border-color: var(--accent-color); color: var(--accent-color); }
.star-scheme i { width: 9px; height: 9px; border-radius: 50%; }
.star-scheme.lab { padding: 0 6px; }
.star-graph-meta { margin-left: auto; font-size: var(--fs-2xs); color: var(--text-tertiary); font-variant-numeric: tabular-nums; }
.star-stage { height: 380px; border-radius: var(--radius-md); overflow: hidden; border: 1px solid var(--border-color); }
.star-hint { margin-top: var(--sp-2); }
.palette-lab { padding: 12px 14px; margin-bottom: var(--sp-2); border: 1px solid var(--border-color); border-radius: var(--radius-md); background: var(--bg-surface); }
.palette-lab-head { display: flex; align-items: baseline; gap: var(--sp-2); margin-bottom: 10px; }
.palette-lab-head strong { font-size: var(--fs-sm); }
.palette-lab-head span { font-size: var(--fs-2xs); color: var(--text-tertiary); }
.palette-grid { display: flex; flex-wrap: wrap; gap: 8px 14px; }
.palette-field { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-2xs); color: var(--text-secondary); }
.palette-field input[type=color] { width: 24px; height: 24px; padding: 0; border: 1px solid var(--border-color); border-radius: 5px; background: transparent; cursor: pointer; }
.palette-actions { display: flex; gap: 6px; margin-top: 12px; }
.palette-cohesion { display: flex; align-items: center; gap: 10px; margin-top: 12px; font-size: var(--fs-2xs); color: var(--text-secondary); }
.palette-cohesion input[type=range] { flex: 1; max-width: 200px; }
.palette-cohesion em { font-style: normal; font-variant-numeric: tabular-nums; color: var(--accent-color); }
.graph-empty-text { font-size: var(--fs-sm); color: var(--text-tertiary); margin: 0; }

/* 主题地图：一张连续纸面，主题只作淡墨文字标签，内容按类型分点径散布。
   悬停只高亮相邻节点，不放大布局、不上浮；色板来自固定 token 序列。 */
.map-pane { flex: 1; min-height: 0; overflow: auto; padding: var(--sp-3) var(--sp-4) var(--sp-4); }
.map-topline { display: flex; align-items: baseline; justify-content: space-between; gap: var(--sp-3); }
.map-caption { font-size: var(--fs-xs); color: var(--text-tertiary); }
.map-meta { font-size: var(--fs-xs); color: var(--text-tertiary); font-variant-numeric: tabular-nums; white-space: nowrap; }
.map-filters { display: flex; gap: 6px; flex-wrap: wrap; margin-top: var(--sp-2); }
.map-filter { height: 26px; padding: 0 12px; border-radius: var(--radius-pill); border: 1px solid var(--border-color); background: transparent; color: var(--text-secondary); font-size: var(--fs-xs); cursor: pointer; transition: color var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard); }
.map-filter:hover { color: var(--text-primary); }
.map-filter.active { border-color: var(--accent-color); color: var(--accent-color); }
.map-area { position: relative; height: 380px; margin-top: var(--sp-2); border-top: 1px solid var(--border-color); }
.map-lines { position: absolute; inset: 0; width: 100%; height: 100%; }
.map-lines line { stroke: var(--text-tertiary); stroke-width: .8; opacity: .35; transition: opacity var(--dur-base) var(--ease-standard), stroke-width var(--dur-base) var(--ease-standard); }
.map-lines line.muted { opacity: .06; }
.map-lines line.focus { opacity: .8; stroke-width: 1.4; }
.map-cluster-label { position: absolute; transform: translateX(-50%); font-size: var(--fs-sm); font-weight: var(--fw-semibold); color: var(--text-tertiary); pointer-events: none; white-space: nowrap; }
.map-node { position: absolute; transform: translate(-50%, -50%); border: none; border-radius: 50%; padding: 0; box-shadow: 0 0 0 2px var(--bg-surface); cursor: pointer; transition: opacity var(--dur-base) var(--ease-standard), transform var(--dur-base) var(--ease-standard); }
.map-node.dim { opacity: .15; }
.map-node.hover { transform: translate(-50%, -50%) scale(1.25); }
.map-preview { position: absolute; z-index: 5; width: 220px; padding: 12px 14px; background: var(--bg-elevated); border: 1px solid var(--border-color); border-radius: var(--radius-md); box-shadow: var(--shadow-md); pointer-events: none; }
.map-preview small { font-size: var(--fs-2xs); color: var(--text-tertiary); }
.map-preview p { font-size: var(--fs-base); font-weight: var(--fw-semibold); margin: 5px 0 4px; line-height: 1.4; }
.replay-row { display: flex; align-items: center; gap: 10px; margin-top: var(--sp-3); font-size: var(--fs-xs); color: var(--text-tertiary); }
.replay-steps { display: flex; gap: 4px; flex-wrap: wrap; flex: 1; }
.replay-step { font-size: var(--fs-2xs); padding: 3px 7px; border-radius: var(--radius-pill); border: 1px solid var(--border-color); background: transparent; color: var(--text-secondary); cursor: pointer; font-variant-numeric: tabular-nums; }
.replay-step.active { border-color: var(--accent-color); color: var(--accent-color); background: var(--accent-soft); }
.replay-label { min-width: 84px; text-align: right; font-variant-numeric: tabular-nums; }
.graph-empty { height: 100%; min-height: 260px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--sp-3); color: var(--text-tertiary); font-size: var(--fs-sm); text-align: center; }
.insight-right .gov-section { flex: 1; min-height: 0; overflow: auto; padding: var(--sp-4); }

/* 治理态：宽屏双列表单塞进并列窄栏会被压成竖排单字，改为让治理面板占满内容区。
   图谱态仍保持「文档 + 图谱」并列，tab 可随时切回。 */
.kg-page.is-governance .insight-split { grid-template-columns: 1fr; }
.kg-page.is-governance .insight-left { display: none; }
.kg-page.is-governance .insight-right { width: 100%; }
.kg-page.is-governance .gov-section { padding: var(--sp-5); }
/* 卡片头部左侧文字区允许收缩换行，避免长 hint 被挤成单字竖排 */
.gov-card-head > div { min-width: 0; }
.gov-card-head p { line-height: 1.5; }

@media (max-width: 820px) {
  .insight-split { grid-template-columns: 1fr; }
  .insight-right { min-height: 420px; }
}
.page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp-4); margin-bottom: var(--sp-5); }
.page-title { font-size: var(--fs-2xl); font-weight: var(--fw-semibold); letter-spacing: -0.01em; margin: 0 0 var(--sp-2); }
.page-desc { font-size: var(--fs-base); color: var(--text-secondary); margin: 0; line-height: 1.6; max-width: 760px; }
.head-actions { display: flex; gap: var(--sp-2); align-items: center; }

/* 指标摘要：一条轻量横条，避免三张同款卡并排时的重复感 */
.stat-strip { display: flex; align-items: center; margin-bottom: var(--sp-5); padding: 11px 16px; border: 1px solid var(--border-color); border-radius: var(--radius-sm); background: var(--bg-sunken); }
.stat-item { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; padding: 0 16px; border-right: 1px solid var(--border-color); }
.stat-item:first-child { padding-left: 0; }
.stat-item:last-child { border-right: 0; padding-right: 0; }
.stat-icon { flex: none; color: var(--accent-color); }
.stat-value { font-size: var(--fs-lg); font-weight: var(--fw-semibold); letter-spacing: -0.01em; line-height: 1.2; font-variant-numeric: tabular-nums; }
.stat-label { font-size: var(--fs-sm); color: var(--text-tertiary); white-space: nowrap; }

.kg-tabs { display: flex; gap: var(--sp-1); border-bottom: 1px solid var(--border-color); margin-bottom: var(--sp-5); }
.kg-tab { border: 0; background: transparent; color: var(--text-secondary); font-size: var(--fs-base); padding: 8px 14px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; font-family: inherit; transition: color var(--dur-fast) var(--ease-standard); }
.kg-tab:hover { color: var(--text-primary); }
.kg-tab.active { color: var(--accent-color); border-bottom-color: var(--accent-color); font-weight: var(--fw-semibold); }

/* 按钮 / 输入框基础外观统一由 main.css 的 .ui-btn / .ui-input 提供，
   本视图只保留下面这些局部尺寸覆盖 */
.kg-error { font-size: var(--fs-base); padding: 10px 12px; border-radius: var(--radius-sm); background: var(--state-danger-soft); color: var(--state-danger); border: 1px solid var(--state-danger-soft); margin: 0 0 var(--sp-4); }

/* ---------- 文档浏览 ---------- */
.doc-explorer { display: grid; grid-template-columns: 150px minmax(0, 1fr) 250px; gap: var(--sp-3); align-items: start; }
.filter-side { background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: var(--sp-4); }
.filter-search { position: relative; display: block; margin-bottom: var(--sp-4); }
.filter-search .kg-input { padding-left: 30px; }
.search-icon { position: absolute; left: 10px; top: 9px; color: var(--text-tertiary); }
.filter-list { display: flex; flex-direction: column; gap: 2px; }
.filter-item { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); border: 1px solid transparent; background: transparent; border-radius: var(--radius-sm); padding: 7px 9px; cursor: pointer; color: var(--text-secondary); font-size: var(--fs-sm); font-family: inherit; text-align: left; }
.filter-item:hover { background: var(--bg-hover); }
.filter-item.is-empty { color: var(--text-tertiary); opacity: .6; }
.filter-item.is-empty .filter-count { opacity: .85; }
.filter-item.active { background: var(--accent-soft); color: var(--accent-color); border-color: var(--accent-soft); font-weight: var(--fw-semibold); }
.filter-count { font-size: var(--fs-xs); color: var(--text-tertiary); background: var(--bg-sunken); border-radius: var(--radius-pill); min-width: 20px; text-align: center; padding: 1px 6px; font-variant-numeric: tabular-nums; }
.filter-foot { font-size: var(--fs-xs); color: var(--text-tertiary); line-height: 1.55; margin-top: var(--sp-4); padding-top: var(--sp-3); border-top: 1px solid var(--border-color); }

.doc-main { min-width: 0; }
.doc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: var(--sp-3); }
.doc-card { display: block; text-align: left; border: 1px solid var(--border-color); background: var(--bg-surface); border-radius: var(--radius-md); padding: var(--sp-4); cursor: pointer; font-family: inherit; color: var(--text-primary); transition: border-color var(--dur-base) var(--ease-standard), box-shadow var(--dur-base) var(--ease-standard), transform var(--dur-base) var(--ease-standard); min-height: 148px; }
.doc-card:hover { border-color: var(--accent-color); box-shadow: var(--shadow-sm); transform: translateY(-1px); }
.doc-card.selected { border-color: var(--accent-color); box-shadow: var(--focus-ring); }
.doc-card-top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); margin-bottom: 10px; }
/* 徽章基础外观由 .ui-badge 提供（统一中性令牌），这里只保留尺寸变体 */
.file-badge.large { font-size: var(--fs-sm); padding: 4px 9px; }
.file-badge.small { font-size: 9px; padding: 2px 5px; }
.doc-meta { font-size: var(--fs-xs); color: var(--text-tertiary); font-variant-numeric: tabular-nums; }
.doc-title { font-size: var(--fs-base); font-weight: var(--fw-semibold); margin: 0 0 7px; line-height: 1.45; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.doc-summary { font-size: var(--fs-sm); color: var(--text-secondary); line-height: 1.55; margin: 0 0 11px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 36px; }
.doc-tags { display: flex; gap: 5px; flex-wrap: wrap; }
.doc-tag { font-size: var(--fs-2xs); padding: 2px 7px; border-radius: var(--radius-pill); background: var(--bg-sunken); color: var(--text-secondary); border: 1px solid var(--border-color); }
/* 「未抽取到概念」是提示而非概念标签，去掉徽章外观避免误读 */
.doc-tag.muted { padding-left: 0; background: transparent; border: 0; color: var(--text-tertiary); }
.doc-empty { grid-column: 1 / -1; text-align: center; padding: 80px 20px; color: var(--text-tertiary); }
.empty-mark { color: var(--border-strong); opacity: .8; }
.doc-empty h3 { font-size: var(--fs-md); font-weight: var(--fw-semibold); color: var(--text-secondary); margin: 14px 0 6px; }
.doc-empty p { font-size: var(--fs-sm); margin: 0; line-height: 1.6; }

.doc-detail { background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: var(--sp-4); max-height: 660px; overflow-y: auto; }
.detail-hero { padding-bottom: var(--sp-4); border-bottom: 1px solid var(--border-color); }
.detail-hero h3 { font-size: var(--fs-md); font-weight: var(--fw-semibold); margin: 10px 0 5px; word-break: break-word; }
.detail-path { font-size: var(--fs-xs); color: var(--text-tertiary); margin: 0; word-break: break-all; line-height: 1.5; }
.detail-section { padding: var(--sp-4) 0; border-bottom: 1px solid var(--border-color); }
.detail-section:last-child { border-bottom: 0; }
.detail-section h4 { font-size: var(--fs-sm); font-weight: var(--fw-semibold); margin: 0 0 9px; color: var(--text-secondary); }
.chip-wrap { display: flex; flex-wrap: wrap; gap: 5px; }
.evidence-card { font-size: var(--fs-xs); line-height: 1.6; padding: 9px 10px; margin: 0 0 6px; border-radius: var(--radius-sm); background: var(--bg-sunken); color: var(--text-secondary); }
.detail-none { font-size: var(--fs-xs); color: var(--text-tertiary); margin: 0; }
.related-list { display: flex; flex-direction: column; gap: 4px; }
.related-item { display: flex; align-items: center; gap: 7px; border: 0; background: transparent; border-radius: var(--radius-xs); padding: 5px 6px; cursor: pointer; text-align: left; color: var(--text-primary); font-family: inherit; font-size: var(--fs-sm); }
.related-item:hover { background: var(--bg-hover); }
.related-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.detail-placeholder { text-align: center; padding: 70px 12px; color: var(--text-tertiary); }
.placeholder-mark { font-size: 34px; color: var(--border-strong); }
.detail-placeholder h3 { font-size: var(--fs-md); font-weight: var(--fw-semibold); color: var(--text-secondary); margin: 12px 0 6px; }
.detail-placeholder p { font-size: var(--fs-sm); margin: 0; line-height: 1.6; }

/* ---------- 治理 ---------- */
/* 两列各自按内容收紧，不强行等高：把空态卡拉到表单卡高度反而更空 */
.gov-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-4); align-items: start; }
.gov-column { display: flex; flex-direction: column; gap: var(--sp-4); min-width: 0; }
.gov-card { background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 12px 14px; align-self: start; width: 100%; box-sizing: border-box; }
.gov-card h3 { font-size: var(--fs-md); font-weight: var(--fw-semibold); margin: 0 0 10px; }
.gov-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp-3); }
.gov-card-head h3 { margin-bottom: 4px; }
.gov-card-head p { font-size: var(--fs-sm); color: var(--text-tertiary); margin: 0; }
.gov-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 12px; }
.gov-stats div { background: var(--bg-sunken); border-radius: var(--radius-sm); padding: 8px 6px; text-align: center; }
.gov-stats strong { display: block; font-size: var(--fs-xl); font-weight: var(--fw-semibold); font-variant-numeric: tabular-nums; }
.gov-stats strong.alert { color: var(--state-warning); }
.gov-stats span { font-size: var(--fs-xs); color: var(--text-tertiary); }
.gov-notice { font-size: var(--fs-sm); color: var(--state-success); background: var(--state-success-soft); padding: 8px 10px; border-radius: var(--radius-sm); margin: var(--sp-3) 0 0; }
/* 空态统一为一行紧凑提示（含中性圆点），三张空卡高度一致、不再占纵向空间 */
.gov-empty { display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 32px; font-size: var(--fs-xs); color: var(--text-tertiary); padding: 6px 0; text-align: center; }
.gov-empty::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--border-strong); flex: none; }
.conflict-card { border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 11px; margin-bottom: 8px; }
.conflict-top { display: flex; justify-content: space-between; gap: 8px; font-size: var(--fs-base); }
.conflict-meta { font-size: var(--fs-xs); color: var(--text-tertiary); margin: 5px 0 9px; }
.conflict-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.gov-badge { font-size: var(--fs-2xs); padding: 2px 8px; border-radius: var(--radius-pill); background: var(--bg-hover); color: var(--text-secondary); white-space: nowrap; }
.gov-badge.open { background: var(--state-warning-soft); color: var(--state-warning); }
.gov-badge.resolved { background: var(--state-success-soft); color: var(--state-success); }
.gov-badge.info { background: var(--state-info-soft); color: var(--state-info); }
.ledger-row { display: flex; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--border-color); font-size: var(--fs-sm); flex-wrap: wrap; }
.ledger-target { flex: 1; min-width: 0; word-break: break-all; }
.ledger-row small { width: 100%; color: var(--text-tertiary); font-size: var(--fs-xs); }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: var(--sp-3); }
.form-grid label { display: flex; flex-direction: column; gap: 5px; font-size: var(--fs-xs); color: var(--text-secondary); }
.form-grid .span-2 { grid-column: span 2; }
.gov-hint { font-size: var(--fs-xs); color: var(--text-tertiary); margin: 9px 0 0; line-height: 1.5; }

@media (max-width: 1180px) {
  .doc-explorer { grid-template-columns: 170px minmax(0, 1fr); }
  .doc-detail { grid-column: 1 / -1; max-height: none; }
}

/* ---------- 索引状态 / 检索模式 / 证据回溯 / 事实历史 ---------- */
/* 状态条：未配置 / 模型变更是真正需要被看见的警示，不再与统计条同款灰底 */
.index-status { display: flex; align-items: center; gap: var(--sp-2); padding: 9px 12px; margin: 0 0 var(--sp-4); border: 1px solid var(--border-color); border-radius: var(--radius-sm); background: var(--bg-sunken); font-size: var(--fs-xs); color: var(--text-secondary); }
.index-status.unconfigured, .index-status.model_changed { background: var(--state-warning-soft); border-color: var(--state-warning); }
.index-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--state-success); flex: none; }
.index-status.model_changed .index-dot, .index-status.unconfigured .index-dot { background: var(--state-warning); }
.index-status.empty .index-dot { background: var(--state-neutral); }
.index-text { flex: 1; min-width: 0; color: var(--text-primary); font-weight: var(--fw-medium); }
.index-status.unconfigured .index-text, .index-status.model_changed .index-text { color: var(--state-warning); }
.index-meta { font-variant-numeric: tabular-nums; color: var(--text-tertiary); white-space: nowrap; }
.kg-notice { margin: -6px 0 var(--sp-3); font-size: var(--fs-xs); color: var(--state-success); word-break: break-all; }
.mode-select { display: block; flex: none; }
.mode-select .kg-input { min-width: 104px; height: 30px; padding: 0 6px; font-size: var(--fs-xs); cursor: pointer; }
.insight-left .mode-select { margin: 0; }
/* 并列视图里：第一行 = 搜索框 + 检索模式，第二行 = 横向紧凑类型筛选 */
.insight-left .filter-side { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 10px; align-items: center; }
.insight-left .filter-search { grid-column: 1; min-width: 0; margin: 0; flex: none; }
.insight-left .mode-select { grid-column: 2; }
.insight-left .filter-list { grid-column: 1 / -1; display: flex; flex-direction: row; flex-wrap: wrap; justify-content: flex-start; gap: 6px; flex: none; }
.evidence-card { display: flex; flex-direction: column; gap: 4px; width: 100%; text-align: left; padding: 8px 10px; margin: 0 0 6px; border: 1px solid var(--border-color); border-radius: var(--radius-sm); background: var(--bg-sunken); color: var(--text-secondary); font-size: var(--fs-xs); line-height: 1.6; cursor: pointer; font-family: inherit; transition: border-color var(--dur-fast) var(--ease-standard); }
.evidence-card:hover { border-color: var(--accent-color); background: var(--bg-hover); }
.evidence-snippet { word-break: break-word; }
.evidence-path { display: inline-flex; align-items: center; gap: 3px; font-size: var(--fs-2xs); color: var(--text-tertiary); word-break: break-all; }
.fact-timeline { display: flex; flex-direction: column; gap: 6px; }
.fact-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 7px 9px; border-radius: var(--radius-sm); background: var(--bg-sunken); font-size: var(--fs-xs); }
.fact-row.superseded { opacity: .72; }
.fact-badge { padding: 1px 6px; border-radius: var(--radius-xs); font-size: var(--fs-2xs); background: var(--state-success-soft); color: var(--state-success); white-space: nowrap; }
.fact-row.superseded .fact-badge { background: var(--state-warning-soft); color: var(--state-warning); }
.fact-body { flex: 1; min-width: 0; word-break: break-word; }
.fact-row small { width: 100%; font-size: var(--fs-2xs); color: var(--text-tertiary); }
</style>
