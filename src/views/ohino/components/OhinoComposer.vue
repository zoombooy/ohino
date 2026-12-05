<template>
  <div class="ohino-composer" :class="`is-${variant}`" @click="closeAllDropdowns">
    <!-- 创造模式：AionUi 风格彩色图标带，每个产物一枚独立图标 -->
    <Transition name="creation-strip">
      <div v-if="isCreateMode" class="creation-strip-wrap">
        <div class="creation-strip" role="toolbar" :aria-label="t('ohino.creationStripLabel')">
          <template v-if="creationItems.length">
            <button
              v-for="(item, index) in creationItems"
              :key="item.id"
              class="creation-chip"
              :class="[`tone-${(index % 6) + 1}`, { 'is-draft': item.status === 'draft' }]"
              :style="{ '--chip-index': index }"
              type="button"
              :data-tip="creationTooltip(item)"
              :aria-label="creationTooltip(item)"
              @click="useCreation(item)"
            >
              <component :is="creationIcon(item, index)" :size="17" :stroke-width="1.8" />
            </button>
          </template>
          <span v-else class="creation-empty">{{ t('ohino.creationEmpty') }}</span>
          <button
            class="creation-chip creation-add"
            type="button"
            :data-tip="t('ohino.creationAdd')"
            :aria-label="t('ohino.creationAdd')"
            @click.stop="toggleDropdown('plus', $event)"
          >
            <Plus :size="17" :stroke-width="1.8" />
          </button>
        </div>
      </div>
    </Transition>

    <ChatInputBox
      ref="chatInputRef"
      :model-value="modelBinding ? undefined : modelValue"
      :model-binding="modelBinding"
      @update:model-value="handleInputUpdate"
      :placeholder="placeholder || t('ohino.placeholder')"
      :is-streaming="isStreaming"
      :attachments="attachments"
      :show-reference-buttons="false"
      :dropdown-direction="variant === 'conversation' ? 'up' : 'down'"
      @send="handleSend"
      @stop="$emit('stop')"
    >
      <template #actions-left>
        <!-- 加号菜单：附件/图片/知识库/工具/技能/MCP -->
        <button class="action-btn plus-btn" type="button" :title="t('ohino.addAttachment')" @click.stop="toggleDropdown('plus', $event)">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
        </button>

        <!-- 工作区 / 工作模式选择条（截图4风格） -->
      <div class="composer-context-bar">
        <button class="context-btn" type="button" @click.stop="toggleDropdown('workspace', $event)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
          </svg>
          <span>{{ workspaceLabel }}</span>
          <svg class="chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </button>
        <button class="context-btn" type="button" @click.stop="toggleDropdown('mode', $event)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="3"></circle>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
          </svg>
          <span>{{ currentModeLabel }}</span>
          <svg class="chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </button>
        <button
          v-if="isCreateMode"
          class="context-btn create-target-btn"
          type="button"
          @click.stop="toggleDropdown('createTarget', $event)"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M12 2l2.4 5.3 5.6.6-4.2 3.8 1.2 5.5L12 15.3 7 18.2l1.2-5.5L4 8.9l5.6-.6z"></path>
          </svg>
          <span>{{ t(`ohino.${effectiveTargetMeta.i18n}`) }}</span>
          <span v-if="!ohinoStore.createTarget.manual && recommendedTarget.hits.length" class="rec-tag">{{ t('ohino.createTargetRecommended') }}</span>
          <svg class="chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </button>
        <div
          v-if="workbenchTarget"
          class="context-btn workbench-target-btn"
          :title="workbenchTarget.name"
          @click.stop
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect>
          </svg>
          <span>{{ workbenchTarget.name }}</span>
          <button class="workbench-target-del" type="button" @click.stop="removeWorkbenchTarget">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <!-- auto 由意图识别自动决定，无需常驻开关；force/off 时显示以便切回 -->
        <button
          v-if="uiMode !== 'auto'"
          class="context-btn ui-mode-btn"
          :class="`ui-mode-${uiMode}`"
          type="button"
          :title="t('ohino.generativeUiHint')"
          @click.stop="cycleUiMode"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect>
          </svg>
          <span>{{ uiModeLabel }}</span>
          <span class="ui-mode-dot"></span>
        </button>
        </div>
      </template>

      <template #actions-right>
        <button class="action-btn dropdown-btn model-trigger" type="button" @click.stop="toggleDropdown('model', $event)">
          <img :src="currentModelIcon" class="trigger-model-icon" alt="" />
          <span>{{ currentModelName }}</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </button>
      </template>
    </ChatInputBox>

    <Teleport to="body">
      <!-- 工作区下拉：搜索 / 不使用项目 / 已有项目 / 新建 / 从历史对话添加 -->
      <div v-if="showWorkspaceDropdown" class="dropdown-overlay" :style="workspaceDropdownStyle" @click.stop>
        <div class="dropdown-panel workspace-dropdown">
          <div class="panel-search">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="7"></circle><line x1="20" y1="20" x2="16.65" y2="16.65"></line>
            </svg>
            <input v-model="workspaceSearch" type="text" :placeholder="t('ohino.searchWorkspace')" />
          </div>
          <div class="workspace-scroll">
            <div
              class="dropdown-item workspace-item"
              :class="{ active: selectedWorkspaceId === 'none' }"
              @click="selectWorkspace('none')"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="9" y1="15" x2="15" y2="9"></line><polyline points="15 14 15 9 10 9"></polyline>
              </svg>
              <span class="workspace-item-name">{{ t('ohino.noWorkspace') }}</span>
              <svg v-if="selectedWorkspaceId === 'none'" class="item-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
            </div>
            <template v-if="filteredWorkspaces.length">
              <div
                v-for="ws in filteredWorkspaces"
                :key="ws.id"
                class="dropdown-item workspace-item"
                :class="{ active: selectedWorkspaceId === ws.id }"
                @click="selectWorkspace(ws.id)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                </svg>
                <span class="workspace-item-name">{{ ws.name }}</span>
                <span v-if="ws.path" class="workspace-item-path" :title="ws.path">{{ baseName(ws.path) }}</span>
                <svg v-if="selectedWorkspaceId === ws.id" class="item-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                <button class="workspace-del" type="button" :title="t('ohino.remove')" @click.stop="removeWorkspaceItem(ws.id)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
              </div>
            </template>
            <div v-else class="workspace-empty">{{ t('ohino.noExistingWorkspace') }}</div>
          </div>
          <div class="workspace-footer">
            <div class="workspace-footer-item" @click="startCreateWorkspace">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="12" y1="8" x2="12" y2="16"></line><line x1="8" y1="12" x2="16" y2="12"></line></svg>
              <span>{{ t('ohino.newWorkspace') }}</span>
            </div>
            <div class="workspace-footer-item" @click="toggleHistorySubmenu">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path><polyline points="3 3 3 8 8 8"></polyline><polyline points="12 7 12 12 15 14"></polyline></svg>
              <span>{{ t('ohino.fromHistory') }}</span>
              <svg class="footer-chev" :class="{ open: showHistorySub }" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 6 15 12 9 18"></polyline></svg>
            </div>
            <div v-if="showHistorySub" class="history-submenu">
              <template v-if="historyWorkspaces.length">
                <div
                  v-for="session in historyWorkspaces"
                  :key="session.id"
                  class="dropdown-item history-sub-item"
                  @click="addWorkspaceFromSession(session)"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                  <span class="workspace-item-name">{{ session.title || t('ohino.untitledSession') }}</span>
                  <span class="workspace-item-path" :title="session.folderPath">{{ baseName(session.folderPath) }}</span>
                </div>
              </template>
              <div v-else class="workspace-empty">{{ t('ohino.noHistoryWorkspace') }}</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 模式下拉 -->
      <div v-if="showModeDropdown" class="dropdown-overlay" :style="modeDropdownStyle" @click.stop>
        <div class="dropdown-panel mode-dropdown">
          <div
            v-for="mode in chatModes"
            :key="mode.value"
            class="dropdown-item"
            :class="{ active: ohinoStore.mode === mode.value }"
            @click="selectMode(mode.value)"
          >
            {{ t(`ohino.${mode.i18n}`) }}
          </div>
        </div>
      </div>

      <!-- 创建目标下拉 -->
      <div v-if="showCreateTargetDropdown" class="dropdown-overlay" :style="createTargetDropdownStyle" @click.stop>
        <div class="dropdown-panel create-target-dropdown">
          <div class="create-target-hint">{{ t('ohino.createTargetSelectHint') }}</div>
          <div
            v-if="!ohinoStore.createTarget.manual && recommendedTarget.hits.length"
            class="create-target-recommend"
          >
            <span class="rec-tag">{{ t('ohino.createTargetRecommended') }}</span>
            {{ t('ohino.createTargetReason') }}：
            <span class="rec-hits">{{ recommendedTarget.hits.join('、') }}</span>
          </div>
          <div
            v-for="target in createTargets"
            :key="target.value"
            class="dropdown-item create-target-item"
            :class="{
              active: effectiveCreateTarget === target.value,
              recommended: !ohinoStore.createTarget.manual && recommendedTarget.value === target.value && target.value !== 'auto'
            }"
            @click="selectCreateTarget(target.value)"
          >
            <svg class="create-target-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" v-html="target.icon"></svg>
            <div class="create-target-text">
              <div class="create-target-name">
                {{ t(`ohino.${target.i18n}`) }}
                <span v-if="!ohinoStore.createTarget.manual && recommendedTarget.value === target.value && target.value !== 'auto'" class="rec-tag">{{ t('ohino.createTargetRecommended') }}</span>
              </div>
              <div class="create-target-desc">{{ t(`ohino.${target.descI18n}`) }}</div>
            </div>
            <svg v-if="effectiveCreateTarget === target.value" class="item-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
          </div>
        </div>
      </div>

      <!-- 加号菜单 -->
      <div v-if="showPlusDropdown" class="dropdown-overlay" :style="plusDropdownStyle" @click.stop>
        <div ref="plusPanelRef" class="dropdown-panel plus-dropdown">
          <div class="plus-menu-item" @click="uploadFiles(false)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg>
            <span>{{ t('ohino.addAttachment') }}</span>
          </div>
          <div class="plus-menu-item" @click="uploadFiles(true)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>
            <span>{{ t('ohino.uploadImage') }}</span>
          </div>
          <div class="plus-menu-sep"></div>
          <div class="plus-menu-item has-sub" @mouseenter="openSub('kb', $event)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path></svg>
            <span>{{ t('ohino.selectKnowledge') }}</span>
            <svg class="sub-arrow" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
          </div>
          <div class="plus-menu-item has-sub" @mouseenter="openSub('tool', $event)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path></svg>
            <span>{{ t('ohino.selectTool') }}</span>
            <svg class="sub-arrow" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
          </div>
          <div class="plus-menu-item has-sub" @mouseenter="openSub('skill', $event)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l2.4 6.9L21 12l-6.6 3.1L12 22l-2.4-6.9L3 12l6.6-3.1L12 2z"></path></svg>
            <span>{{ t('ohino.selectSkill') }}</span>
            <svg class="sub-arrow" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
          </div>
          <div class="plus-menu-item has-sub" @mouseenter="openSub('mcp', $event)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M12 2v7M12 15v7M2 12h7M15 12h7"></path></svg>
            <span>{{ t('ohino.selectMcp') }}</span>
            <svg class="sub-arrow" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
          </div>
          <div class="plus-menu-item has-sub" @mouseenter="openWorkbenchSub">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect></svg>
            <span>{{ t('ohino.selectWorkbench') }}</span>
            <svg class="sub-arrow" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
          </div>
        </div>

        <!-- 二级菜单独立定位，避免主菜单滚动时被裁切 -->
        <div
          v-if="activeSub"
          ref="plusSubRef"
          class="dropdown-panel plus-sub-panel"
          :style="plusSubDropdownStyle"
          @mouseenter="activeSub = activeSub"
          @mouseleave="activeSub = null"
        >
          <template v-if="activeSub === 'kb'">
            <div class="sub-title">{{ t('ohino.selectKnowledge') }}</div>
            <div v-if="!selectableKbList || selectableKbList.length === 0" class="sub-empty">{{ t('ohino.kbEmpty') }}</div>
            <template v-else>
              <div class="sub-item" @click="handleSelectKb({ name: t('ohino.allKb'), categoryId: null })">{{ t('ohino.allKb') }}</div>
              <template v-for="category in selectableKbList" :key="category.id">
                <div v-for="item in category.items" :key="item.id" class="sub-item" @click="handleSelectKb({ name: item.name, categoryId: category.id })">{{ item.name }}</div>
              </template>
            </template>
          </template>
          <template v-else-if="activeSub === 'tool'">
            <div class="sub-title">{{ t('ohino.selectTool') }}</div>
            <div v-if="!toolList.length" class="sub-empty">—</div>
            <div v-for="tool in toolList" :key="tool.name" class="sub-item" :title="tool.description" @click="mentionItem(tool.name)">{{ tool.name }}</div>
          </template>
          <template v-else-if="activeSub === 'skill'">
            <div class="sub-title">{{ t('ohino.selectSkill') }}</div>
            <div v-if="!skillList.length" class="sub-empty">—</div>
            <div v-for="skill in skillList" :key="skill.id" class="sub-item" :title="skill.description" @click="mentionItem(skill.name)">{{ skill.name }}</div>
          </template>
          <template v-else-if="activeSub === 'mcp'">
            <div class="sub-title">{{ t('ohino.selectMcp') }}</div>
            <div v-if="!mcpList.length" class="sub-empty">—</div>
            <div v-for="mcp in mcpList" :key="mcp.name || mcp.id" class="sub-item" @click="mentionItem(mcp.name || mcp.id)">{{ mcp.name || mcp.id }}</div>
          </template>
          <template v-else-if="activeSub === 'workbench'">
            <div class="sub-title">{{ t('ohino.selectWorkbench') }}</div>
            <div v-if="!workbenchConnectors.length" class="sub-empty">{{ t('ohino.workbenchEmpty') }}</div>
            <div
              v-for="c in workbenchConnectors"
              :key="c.id"
              class="sub-item workbench-sub-item"
              :class="{ active: workbenchTarget?.id === c.id }"
              :title="c.loginUrl"
              @click="selectWorkbenchTarget(c)"
            >
              <span class="wb-name">{{ c.name }}</span>
              <span v-if="c.status === 'connected'" class="wb-status">{{ t('ohino.wbLoggedIn') }}</span>
            </div>
          </template>
        </div>
      </div>

      <!-- 模型下拉（可搜索、分组、能力角标、上下文长度） -->
      <div v-if="showModelDropdown" class="dropdown-overlay" :style="modelDropdownStyle" @click.stop>
        <div class="dropdown-panel model-dropdown">
          <div class="model-search-row">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
            <input v-model="modelSearch" class="model-search-input" type="text" :placeholder="t('ohino.searchModel')" @click.stop />
          </div>
          <div v-if="isArenaMode" class="arena-hint-row">
            <span>{{ t('ohino.arenaSelectHint') }}</span>
            <span class="arena-count">{{ ohinoStore.arenaModelIds.length }}/4</span>
          </div>
          <div class="model-row model-think-row">
            <span class="model-label">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
              {{ t('ohino.thinkMode') }}
            </span>
            <div class="think-tabs">
              <button class="think-tab" :class="{ active: ohinoStore.thinkMode === 'fast' }" type="button" @click="ohinoStore.setThinkMode('fast')">{{ t('ohino.thinkFast') }}</button>
              <button class="think-tab" :class="{ active: ohinoStore.thinkMode === 'deep' }" type="button" @click="ohinoStore.setThinkMode('deep')">{{ t('ohino.thinkDeep') }}</button>
            </div>
          </div>
          <div class="model-model-list">
            <template v-for="group in groupedModels" :key="group.label">
              <div class="model-group-label">{{ group.label }}</div>
              <div
                v-for="model in group.models"
                :key="model.id"
                class="model-item"
                :class="{ active: isArenaMode ? ohinoStore.arenaModelIds.includes(model.id) : ohinoStore.modelId === model.id }"
                @click="isArenaMode ? toggleArenaModel(model.id) : selectModel(model.id)"
              >
                <img :src="model.icon" class="model-icon" alt="" />
                <div class="model-info">
                  <div class="model-name-line">
                    <span class="model-name">{{ model.modelName }}</span>
                    <span v-if="model.contextLabel" class="model-ctx">{{ model.contextLabel }}</span>
                  </div>
                  <div class="model-badges">
                    <span v-if="model.capabilities.vision" class="cap-badge cap-vision">{{ t('ohino.capVision') }}</span>
                    <span v-if="model.capabilities.reasoning" class="cap-badge cap-reasoning">{{ t('ohino.capReasoning') }}</span>
                    <span v-if="model.capabilities.tools" class="cap-badge cap-tools">{{ t('ohino.capTools') }}</span>
                    <span v-if="model.capabilities.code" class="cap-badge cap-code">{{ t('ohino.capCode') }}</span>
                    <span v-if="model.embeddingName" class="cap-badge cap-embedding">{{ t('ohino.embedding') }}</span>
                  </div>
                </div>
                <svg v-if="isArenaMode ? ohinoStore.arenaModelIds.includes(model.id) : ohinoStore.modelId === model.id" class="model-check" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
              </div>
            </template>
            <div v-if="groupedModels.length === 0" class="model-empty">{{ t('ohino.selectModel') }}</div>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 新建工作区对话框 -->
    <div v-if="showWorkspaceDialog" class="ws-dialog-mask" @click.stop="showWorkspaceDialog = false">
      <div class="ws-dialog" @click.stop>
        <div class="ws-dialog-title">{{ t('ohino.newWorkspace') }}</div>
        <label class="ws-dialog-label">{{ t('ohino.workspaceName') }}</label>
        <input v-model="newWorkspaceName" class="ws-dialog-input" type="text" :placeholder="t('ohino.workspaceName')" />
        <label class="ws-dialog-label">{{ t('ohino.workspacePath') }}</label>
        <div class="ws-dialog-path">
          <input v-model="newWorkspacePath" class="ws-dialog-input" type="text" :placeholder="t('ohino.workspaceHint')" />
          <button class="ws-dialog-browse" type="button" @click="browseWorkspacePath">…</button>
        </div>
        <div class="ws-dialog-actions">
          <button class="ws-dialog-btn" type="button" @click="showWorkspaceDialog = false">{{ t('ohino.workspaceCancel') }}</button>
          <button class="ws-dialog-btn primary" type="button" @click="createWorkspace">{{ t('ohino.workspaceCreate') }}</button>
        </div>
      </div>
    </div>

    <SelectNoteDialog
      :visible="showNoteDialog"
      @close="showNoteDialog = false"
      @confirm="handleNoteConfirm"
    />

    <KbFileDialog
      :visible="showKbFileDialog"
      :selectable-kb-list="selectableKbList"
      @close="showKbFileDialog = false"
      @select="selectKbFile"
    />
  </div>
</template>

<script setup>
import { computed, nextTick, onActivated, onDeactivated, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Blocks, Bot, Brain, Code2, Compass, FileCode2, FileText, Globe, Network,
  Plug, Plus, Puzzle, Sparkles, Terminal, Wand2, Wrench, Zap
} from 'lucide-vue-next';
import ChatInputBox from '@/components/chat/ChatInputBox.vue';
import SelectNoteDialog from '@/views/knowledge/components/SelectNoteDialog.vue';
import KbFileDialog from '@/views/knowledge/components/KbFileDialog.vue';
import { useOhinoStore } from '@/store';
import { useKnowledgeBaseList } from '@/views/ohino/composables/useKnowledgeBaseList';
import { useModelCatalog } from '@/views/ohino/composables/useModelCatalog';
import { useWorkspaces } from '@/views/ohino/composables/useWorkspaces';
import { refreshHistorySessions } from '@/views/ohino/composables/useConversationHistory';
import { CHAT_MODES, CREATE_TARGETS, providerIcons, recommendCreateTarget } from '@/views/ohino/constants';
import { electronService } from '@/services/electron';
import { computeDropdownPlacement } from '@/utils/viewportDropdown';
import { normalizeUiMode, UI_MODES } from '@/ai/openUiIntent';

const props = defineProps({
  modelValue: { type: String, default: '' },
  // 可选绑定对象 { ref }：父级传入后，输入文本由该 ref 承载，父模板不读取其值，避免逐字符重渲染
  modelBinding: { type: Object, default: null },
  isStreaming: { type: Boolean, default: false },
  placeholder: { type: String, default: '' },
  variant: { type: String, default: 'conversation' }
});

const emit = defineEmits(['update:modelValue', 'send', 'stop']);

const { t } = useI18n();
const ohinoStore = useOhinoStore();
const { selectableKbList, loadKbListFromDisk } = useKnowledgeBaseList();
const { customModels, modelList, loadCustomModels } = useModelCatalog();
const {
  workspaces,
  selectedId: selectedWorkspaceId,
  selectedWorkspace,
  selectWorkspace: selectWorkspaceById,
  addWorkspace,
  removeWorkspace,
  reload: reloadWorkspaces
} = useWorkspaces();

const inputText = computed(() => {
  if (props.modelBinding) return props.modelBinding.ref.value || '';
  return props.modelValue || '';
});

// 非绑定模式下仍保持 v-model 兼容（OhinoHome 等旧用法）
function handleInputUpdate(value) {
  if (!props.modelBinding) emit('update:modelValue', value);
}

const attachments = ref([]);
let attachmentIdCounter = 0;
const showNoteDialog = ref(false);
const showKbFileDialog = ref(false);
const showModeDropdown = ref(false);
const showCreateTargetDropdown = ref(false);
const showModelDropdown = ref(false);
const showWorkspaceDropdown = ref(false);
const showPlusDropdown = ref(false);
const modeDropdownStyle = ref({});
const createTargetDropdownStyle = ref({});
const modelDropdownStyle = ref({});
const workspaceDropdownStyle = ref({});
const plusDropdownStyle = ref({});
const plusPanelRef = ref(null);
const plusSubRef = ref(null);
const plusSubDropdownStyle = ref({});
const modelSearch = ref('');
const workspaceSearch = ref('');
const showHistorySub = ref(false);
const activeSub = ref(null);
const activeSubAnchor = ref(null);
const workbenchConnectors = ref([]);
const workbenchTarget = ref(null);
// 生成式 UI 三态：auto（按意图自动）/ force（始终）/ off（关闭）。默认 auto。
const UI_MODE_STORAGE_KEY = 'ohino.uiMode';
function readInitialUiMode() {
  try {
    const raw = localStorage.getItem(UI_MODE_STORAGE_KEY);
    if (raw === 'true') return 'force';   // 兼容旧版本存的 boolean
    if (raw === 'false') return 'auto';
    if (raw) return normalizeUiMode(raw);
  } catch (_e) { /* localStorage 不可用时用默认值 */ }
  return 'auto';
}
const uiMode = ref(readInitialUiMode());
const uiModeLabel = computed(() => t({
  auto: 'ohino.generativeUiAuto',
  force: 'ohino.generativeUiForce',
  off: 'ohino.generativeUiOff'
}[uiMode.value] || 'ohino.generativeUiAuto'));
function cycleUiMode() {
  const idx = UI_MODES.indexOf(uiMode.value);
  uiMode.value = UI_MODES[(idx + 1) % UI_MODES.length];
  try { localStorage.setItem(UI_MODE_STORAGE_KEY, uiMode.value); } catch (_e) { /* 忽略 */ }
}

async function loadWorkbenchConnectors() {
  try {
    const res = await electronService.invoke('workbench_list_connectors');
    const list = res?.success ? (res.connectors || res.result || []) : (Array.isArray(res) ? res : []);
    workbenchConnectors.value = list;
  } catch (_e) {
    workbenchConnectors.value = [];
  }
  if (activeSub.value === 'workbench') nextTick(updatePlusSubPosition);
}

function openSub(name, event) {
  activeSub.value = name;
  activeSubAnchor.value = event?.currentTarget || null;
  nextTick(updatePlusSubPosition);
}

function openWorkbenchSub(event) {
  openSub('workbench', event);
  if (!workbenchConnectors.value.length) loadWorkbenchConnectors();
}

function updatePlusSubPosition() {
  const anchor = activeSubAnchor.value;
  const panel = plusPanelRef.value;
  if (!anchor || !panel || !plusSubRef.value) return;

  const anchorRect = anchor.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  const width = plusSubRef.value.offsetWidth || 180;
  const height = plusSubRef.value.offsetHeight || 340;
  const edge = 8;

  let top = anchorRect.top;
  const maxTop = window.innerHeight - height - edge;
  if (top > maxTop) top = Math.max(edge, maxTop);

  const left = Math.max(edge, Math.min(panelRect.right + 6, window.innerWidth - width - edge));
  plusSubDropdownStyle.value = {
    position: 'fixed',
    top: `${top}px`,
    left: `${left}px`,
    zIndex: '10000'
  };
}

function selectWorkbenchTarget(connector) {
  workbenchTarget.value = { id: connector.id, name: connector.name };
  activeSub.value = null;
  showPlusDropdown.value = false;
}

function removeWorkbenchTarget() {
  workbenchTarget.value = null;
}

const toolList = ref([]);
const skillList = ref([]);
const mcpList = ref([]);

// ---------- 创造模式：我的创造图标带 ----------
const chatInputRef = ref(null);
const creationItems = ref([]);
let creationsLoaded = false;
// 每类产物有一组图标，按位置轮换：同类多个产物也不会撞成同一枚图标
const CREATION_ICONS = {
  skill: [Sparkles, Wand2, Brain, Compass, Zap, Bot],
  plugin: [Plug, Blocks, Puzzle],
  mcp: [Network, Globe],
  tool: [Wrench, Code2, Terminal],
  draft: [FileCode2, FileText]
};
const CREATION_LABEL_KEYS = {
  skill: 'ohino.creationTypeSkill',
  plugin: 'ohino.creationTypePlugin',
  mcp: 'ohino.creationTypeMcp',
  tool: 'ohino.creationTypeTool',
  draft: 'ohino.creationTypeDraft'
};
function creationIcon(item, index = 0) {
  const pool = CREATION_ICONS[item?.type] || CREATION_ICONS.tool;
  return pool[index % pool.length];
}
function creationTooltip(item) {
  if (!item) return '';
  const typeLabel = t(CREATION_LABEL_KEYS[item.type] || 'ohino.creationTypeTool');
  const draftHint = item.status === 'draft' ? `（${t('ohino.creationDraftHint')}）` : '';
  const desc = item.description ? ` · ${item.description}` : '';
  return `${typeLabel} · ${item.name}${draftHint}${desc}`.slice(0, 180);
}

async function loadCreations(force = false) {
  if (creationsLoaded && !force) return;
  try {
    const items = await electronService.invoke('agent-list-creations');
    creationItems.value = Array.isArray(items) ? items.slice(0, 24) : [];
    creationsLoaded = true;
  } catch (_e) {
    // 兼容尚未注册该只读通道的旧客户端：至少把自建 Skill 显示出来
    try {
      const skills = await electronService.invoke('agent-list-skills');
      creationItems.value = (Array.isArray(skills) ? skills : [])
        .filter(skill => skill && !skill.builtin)
        .slice(0, 24)
        .map(skill => ({
          id: `skill:${skill.id || skill.name}`,
          type: 'skill',
          name: skill.name || skill.id,
          description: skill.description || '',
          status: 'ready',
          insertText: `@${skill.name || skill.id} `
        }));
      creationsLoaded = true;
    } catch (_fallbackError) {
      creationItems.value = [];
    }
  }
}

function insertIntoInput(text, newline = false) {
  const current = inputText.value;
  const next = current ? `${current}${newline ? '\n' : ' '}${text}` : text;
  if (props.modelBinding) {
    props.modelBinding.ref.value = next;
  } else {
    emit('update:modelValue', next);
  }
  nextTick(() => chatInputRef.value?.focus());
}

function useCreation(item) {
  if (!item) return;
  insertIntoInput(item.insertText || (item.status === 'draft' ? `继续完善 ${item.path}：` : `@${item.name} `), item.status === 'draft');
}

const chatModes = computed(() => CHAT_MODES);
const createTargets = computed(() => CREATE_TARGETS);
const isCreateMode = computed(() => ohinoStore.mode === 'create');

// 根据当前输入推荐的创建目标；手动选择后不再覆盖。
const recommendedTarget = computed(() => recommendCreateTarget(inputText.value));
const effectiveCreateTarget = computed(() => {
  if (ohinoStore.createTarget.manual) return ohinoStore.createTarget.value;
  return recommendedTarget.value.value;
});
const effectiveTargetMeta = computed(() => (
  CREATE_TARGETS.find(item => item.value === effectiveCreateTarget.value) || CREATE_TARGETS[0]
));

const currentModeLabel = computed(() => {
  const mode = CHAT_MODES.find(item => item.value === ohinoStore.mode);
  return mode ? t(`ohino.${mode.i18n}`) : t('ohino.modeChat');
});

const currentModel = computed(() => customModels.value.find(item => item.id === ohinoStore.modelId) || null);
const isArenaMode = computed(() => ohinoStore.mode === 'arena');

const currentModelName = computed(() => {
  if (isArenaMode.value) {
    const count = ohinoStore.arenaModelIds.length;
    return count ? `${t('ohino.modeArena')} · ${count}` : t('ohino.modeArena');
  }
  if (!currentModel.value) return t('ohino.selectModel');
  const thinkLabel = ohinoStore.thinkMode === 'deep' ? `· ${t('ohino.thinkDeep')}` : `· ${t('ohino.thinkFast')}`;
  return `${currentModel.value.modelName} ${thinkLabel}`;
});
const currentModelIcon = computed(() => {
  if (!currentModel.value) return providerIcons.other;
  return providerIcons[currentModel.value.provider] || providerIcons.other;
});

const workspaceLabel = computed(() => {
  const ws = selectedWorkspace.value;
  return ws && ws.id !== 'none' ? ws.name : t('ohino.selectWorkspace');
});

const filteredWorkspaces = computed(() => {
  const keyword = workspaceSearch.value.trim().toLowerCase();
  const candidates = workspaces.value.filter(ws => ws.id !== 'none');
  if (!keyword) return candidates;
  return candidates.filter(ws => (
    String(ws.name || '').toLowerCase().includes(keyword) ||
    String(ws.path || '').toLowerCase().includes(keyword)
  ));
});

// 只列出带工作目录的历史会话，供“从历史对话添加”恢复为项目
const historyWorkspaces = computed(() => (
  (ohinoStore.historySessions || []).filter(session => (
    session && typeof session.folderPath === 'string' && session.folderPath.trim()
  ))
));

function baseName(path) {
  const parts = String(path || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

const groupedModels = computed(() => {
  const keyword = modelSearch.value.trim().toLowerCase();
  const matched = modelList.value.filter(model => {
    if (!keyword) return true;
    return [model.name, model.modelName, model.providerLabel, model.provider].some(value =>
      String(value || '').toLowerCase().includes(keyword)
    );
  });
  const groups = new Map();
  for (const model of matched) {
    const label = model.providerLabel || t('ohino.selectModel');
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(model);
  }
  return [...groups.entries()].map(([label, models]) => ({ label, models }));
});

function closeAllDropdowns() {
  showModeDropdown.value = false;
  showModelDropdown.value = false;
  showWorkspaceDropdown.value = false;
  showPlusDropdown.value = false;
  showCreateTargetDropdown.value = false;
  showHistorySub.value = false;
  workspaceSearch.value = '';
  activeSub.value = null;
  activeSubAnchor.value = null;
  plusSubDropdownStyle.value = {};
}

const DROPDOWN_LAYOUT = {
  // 5 个模式项实际高度略超 190px；给足高度，配合 .mode-dropdown 不设 max-height，
  // 让所有模式一次性显示、不出现滚动滑块。
  mode: { width: 160, height: 240 },
  createTarget: { width: 340, height: 320 },
  model: { width: 400, height: 420 },
  workspace: { width: 360, height: 430 },
  plus: { width: 200, height: 340 }
};

function computeDropdownStyle(name, rect) {
  return computeDropdownPlacement(rect, {
    ...(DROPDOWN_LAYOUT[name] || { width: 300, height: 320 }),
    preferred: props.variant === 'conversation' ? 'up' : 'auto'
  }).style;
}

function toggleDropdown(name, event) {
  const refs = {
    mode: [showModeDropdown, modeDropdownStyle],
    createTarget: [showCreateTargetDropdown, createTargetDropdownStyle],
    model: [showModelDropdown, modelDropdownStyle],
    workspace: [showWorkspaceDropdown, workspaceDropdownStyle],
    plus: [showPlusDropdown, plusDropdownStyle]
  };
  const entry = refs[name];
  if (!entry) return;
  const [showRef, styleRef] = entry;
  const wasOpen = showRef.value;
  closeAllDropdowns();
  if (wasOpen) return;
  if (name === 'plus') {
    loadPlusSources();
    activeSub.value = null;
  }
  const rect = event.currentTarget.getBoundingClientRect();
  showRef.value = true;
  styleRef.value = computeDropdownStyle(name, rect);
}

function selectMode(mode) {
  ohinoStore.setMode(mode);
  showModeDropdown.value = false;
}

function selectCreateTarget(value) {
  ohinoStore.setCreateTarget(value, true);
  showCreateTargetDropdown.value = false;
}

function selectModel(modelId) {
  ohinoStore.setModelId(modelId);
  showModelDropdown.value = false;
}

function toggleArenaModel(modelId) {
  ohinoStore.toggleArenaModelId(modelId);
}

function selectWorkspace(id) {
  if (selectWorkspaceById(id)) {
    ohinoStore.setWorkspaceId(id);
    showWorkspaceDropdown.value = false;
  }
}

async function toggleHistorySubmenu() {
  showHistorySub.value = !showHistorySub.value;
  if (showHistorySub.value) {
    await refreshHistorySessions();
  }
}

function addWorkspaceFromSession(session) {
  const folderPath = String(session?.folderPath || '').trim();
  if (!folderPath) return;
  const dirName = baseName(folderPath);
  let name = String(session.title || dirName || t('ohino.untitledSession')).slice(0, 30);
  let created = addWorkspace({ name, path: folderPath });
  if (!created && dirName) {
    created = addWorkspace({ name: `${dirName}-${Date.now().toString(36).slice(-4)}`, path: folderPath });
  }
  if (created) {
    ohinoStore.setWorkspaceId(created.id);
    selectWorkspaceById(created.id);
  }
  showWorkspaceDropdown.value = false;
}

function removeWorkspaceItem(id) {
  if (removeWorkspace(id)) {
    ohinoStore.setWorkspaceId(selectedWorkspaceId.value);
  }
}

// ---------- 工作区新建 ----------
const showWorkspaceDialog = ref(false);
const newWorkspaceName = ref('');
const newWorkspacePath = ref('');

function startCreateWorkspace() {
  showWorkspaceDropdown.value = false;
  newWorkspaceName.value = '';
  newWorkspacePath.value = '';
  showWorkspaceDialog.value = true;
}

async function browseWorkspacePath() {
  const result = await electronService.invoke('open-file-dialog', {
    properties: ['openDirectory', 'createDirectory']
  });
  if (result) newWorkspacePath.value = Array.isArray(result) ? result[0] : result;
}

function createWorkspace() {
  const created = addWorkspace({ name: newWorkspaceName.value, path: newWorkspacePath.value });
  if (!created) return;
  ohinoStore.setWorkspaceId(created.id);
  selectWorkspaceById(created.id);
  showWorkspaceDialog.value = false;
}

// ---------- 加号菜单数据源 ----------
async function loadPlusSources() {
  try {
    const [tools, skills, mcps] = await Promise.all([
      electronService.invoke('agent-list-tools'),
      electronService.invoke('agent-list-skills'),
      electronService.invoke('mcp-list-servers')
    ]);
    toolList.value = Array.isArray(tools) ? tools : [];
    skillList.value = Array.isArray(skills) ? skills : [];
    mcpList.value = Array.isArray(mcps) ? mcps : [];
  } catch (error) {
    console.error('Failed to load composer sources:', error);
  }
}

async function uploadFiles(imageOnly) {
  showPlusDropdown.value = false;
  const filters = imageOnly
    ? [{ name: t('ohino.uploadImage'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'] }]
    : [];
  const paths = await electronService.invoke('open-file-dialog', {
    properties: ['openFile', 'multiSelections'],
    filters
  });
  if (!paths) return;
  const list = Array.isArray(paths) ? paths : [paths];
  for (const filePath of list) {
    const name = filePath.split(/[\\/]/).pop() || filePath;
    const isImage = imageOnly || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
    attachments.value.push({
      id: ++attachmentIdCounter,
      type: isImage ? 'image' : 'file',
      typeLabel: isImage ? t('ohino.tagImage') : t('ohino.tagFile'),
      name,
      path: filePath
    });
  }
}

function mentionItem(name) {
  showPlusDropdown.value = false;
  if (!name) return;
  insertIntoInput(`@${name} `);
}

function openNoteSelect() {
  showNoteDialog.value = true;
}

function openKbFileSelect() {
  showKbFileDialog.value = true;
}

function handleSelectKb({ name, categoryId }) {
  attachments.value.push({
    id: ++attachmentIdCounter,
    type: 'kb',
    typeLabel: t('ohino.tagKb'),
    name,
    categoryId: categoryId ?? null
  });
  showPlusDropdown.value = false;
}

function handleNoteConfirm(selectedNotes) {
  if (!selectedNotes?.length) return;
  for (const note of selectedNotes) {
    attachments.value.push({
      id: ++attachmentIdCounter,
      type: 'note',
      typeLabel: t('ohino.tagNote'),
      name: note.title || t('ohino.untitledNote'),
      noteId: note.id,
      content: note.contentText || ''
    });
  }
  showNoteDialog.value = false;
}

function selectKbFile(file) {
  attachments.value.push({
    id: ++attachmentIdCounter,
    type: 'kb-file',
    typeLabel: t('ohino.tagFile'),
    name: file.name,
    path: file.path
  });
  showKbFileDialog.value = false;
}

function removeAttachment(idx) {
  attachments.value.splice(idx, 1);
}

function buildAttachmentData(text) {
  const noteAttachments = attachments.value.filter(item => item.type === 'note');
  const fileAttachments = attachments.value.filter(item => item.type === 'file' || item.type === 'kb-file' || item.type === 'image');
  if (!noteAttachments.length && !fileAttachments.length) return null;

  const refLines = [
    ...noteAttachments.map(note => `${t('ohino.refNote')}${note.name}`),
    ...fileAttachments.map(file => `${t('ohino.refDoc')}${file.name}`)
  ];

  return {
    userMessage: `${text}\n\n---\n${refLines.join('\n')}`,
    attachments: [
      ...noteAttachments.map(note => ({ kind: 'note', name: note.name, noteId: note.noteId })),
      ...fileAttachments.map(file => ({ kind: 'file', name: file.name, path: file.path }))
    ]
  };
}

function handleSend() {
  const text = inputText.value.trim();
  if (!text || props.isStreaming) return;
  const attData = buildAttachmentData(text);
  const kbAttachment = attachments.value.find(item => item.type === 'kb');
  const workspace = selectedWorkspace.value;
  emit('send', {
    text,
    userMessage: attData?.userMessage || text,
    attachments: attData?.attachments || [],
    kbName: kbAttachment?.name || '',
    kbCategoryId: kbAttachment?.categoryId || '',
    mode: ohinoStore.mode,
    createTarget: isCreateMode.value ? effectiveCreateTarget.value : '',
    modelId: ohinoStore.modelId,
    thinkMode: ohinoStore.thinkMode,
    workspaceId: workspace?.id || 'none',
    workspaceName: workspace?.id === 'none' ? t('ohino.noWorkspace') : (workspace?.name || t('ohino.noWorkspace')),
    folderPath: workspace?.path || '',
    workbenchConnectorId: workbenchTarget.value?.id || '',
    uiMode: uiMode.value,
    arenaModelIds: [...ohinoStore.arenaModelIds]
  });
  attachments.value = [];
  workbenchTarget.value = null;
}

watch(() => ohinoStore.mode, (mode) => {
  if (mode === 'agent') {
    attachments.value = attachments.value.filter(item => item.type !== 'kb');
  }
});

// 每次切进创造模式都刷新一次，刚刚生成的 Skill / 草稿能立刻出现在图标带里
watch(isCreateMode, (active) => {
  if (active) loadCreations(true);
});

watch(selectedWorkspaceId, (id) => {
  if (id && ohinoStore.workspaceId !== id) ohinoStore.setWorkspaceId(id);
}, { immediate: true });

onMounted(() => {
  loadCustomModels();
  loadKbListFromDisk();
  reloadWorkspaces();
  if (isCreateMode.value) loadCreations();
  if (ohinoStore.workspaceId && workspaces.value.some(item => item.id === ohinoStore.workspaceId)) {
    selectWorkspaceById(ohinoStore.workspaceId);
  }
});

onActivated(() => {
  loadCustomModels();
  reloadWorkspaces();
});

onDeactivated(closeAllDropdowns);
</script>

<style scoped>
.ohino-composer.is-home :deep(.chat-input-box) {
  padding: 0;
}

.ohino-composer.is-home :deep(.input-wrapper) {
  max-width: 750px;
  border-radius: 28px;
}

/* Conversation input follows the same fluid content width as the message list. */
.ohino-composer.is-conversation :deep(.input-wrapper) {
  width: 100%;
  max-width: 900px;
}

.ohino-composer.is-home :deep(.main-input) {
  padding: 18px 28px 6px;
  font-size: 16px;
  min-height: 52px;
}

/* ---------- 输入框底栏：左侧上下文控件 / 右侧模型与发送 ---------- */
.ohino-composer :deep(.action-left) {
  flex: 1;
  min-width: 0;
}

.ohino-composer :deep(.action-right) {
  flex: none;
}

.composer-context-bar {
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 6px;
  min-width: 0;
}

.context-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-secondary);
  font-size: var(--fs-xs);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard);
}

.context-btn:hover {
  background: var(--bg-secondary);
}

.context-btn .chev {
  opacity: 0.6;
}

/* ---------- 创造模式：AionUi 风格彩色图标带 ---------- */
.creation-strip-wrap {
  box-sizing: border-box;
  display: flex;
  justify-content: center;
  width: 100%;
  max-width: 750px;
  margin: -2px auto 10px;
}

.ohino-composer.is-conversation .creation-strip-wrap {
  max-width: 900px;
}

/* 无容器背景、无标题：图标直接排成一行，靠图标本身区分 */
.creation-strip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px;
  max-width: 100%;
}

.creation-chip {
  --chip-tone: var(--creation-tone-5);
  --chip-tone-soft: var(--creation-tone-5-soft);
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: var(--chip-tone-soft);
  color: var(--chip-tone);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    transform var(--dur-fast) var(--ease-standard);
}

.creation-chip.tone-1 { --chip-tone: var(--creation-tone-1); --chip-tone-soft: var(--creation-tone-1-soft); }
.creation-chip.tone-2 { --chip-tone: var(--creation-tone-2); --chip-tone-soft: var(--creation-tone-2-soft); }
.creation-chip.tone-3 { --chip-tone: var(--creation-tone-3); --chip-tone-soft: var(--creation-tone-3-soft); }
.creation-chip.tone-4 { --chip-tone: var(--creation-tone-4); --chip-tone-soft: var(--creation-tone-4-soft); }
.creation-chip.tone-5 { --chip-tone: var(--creation-tone-5); --chip-tone-soft: var(--creation-tone-5-soft); }
.creation-chip.tone-6 { --chip-tone: var(--creation-tone-6); --chip-tone-soft: var(--creation-tone-6-soft); }

.creation-chip:hover,
.creation-chip:focus-visible {
  border-color: var(--chip-tone);
  transform: translateY(-2px);
}

.creation-chip:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.creation-chip.is-draft {
  border-style: dashed;
  border-color: var(--chip-tone);
  opacity: 0.82;
}

/* 加号：中性、无彩色，与产物图标区分 */
.creation-add {
  --chip-tone: var(--text-tertiary);
  --chip-tone-soft: var(--bg-secondary);
  border-color: var(--border-color);
}

.creation-chip::after {
  content: attr(data-tip);
  position: absolute;
  bottom: calc(100% + 8px);
  left: 50%;
  z-index: var(--z-dropdown);
  max-width: 280px;
  padding: 5px 8px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  box-shadow: var(--shadow-sm);
  color: var(--text-primary);
  font-size: var(--fs-2xs);
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0;
  pointer-events: none;
  transform: translate(-50%, 4px);
  transition: opacity var(--dur-fast) var(--ease-standard), transform var(--dur-fast) var(--ease-standard);
}

.creation-chip:hover::after,
.creation-chip:focus-visible::after {
  opacity: 1;
  transform: translate(-50%, 0);
}

.creation-empty {
  padding: 0 6px;
  color: var(--text-tertiary);
  font-size: var(--fs-xs);
  white-space: nowrap;
}

.creation-strip-enter-active,
.creation-strip-leave-active {
  transition: opacity var(--dur-base) var(--ease-standard),
    transform var(--dur-base) var(--ease-standard);
}

.creation-strip-enter-from,
.creation-strip-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.99);
}

.creation-strip-enter-active .creation-chip {
  animation: creationChipIn var(--dur-base) var(--ease-standard) both;
  animation-delay: calc(var(--chip-index, 0) * 24ms);
}

@keyframes creationChipIn {
  from { opacity: 0; transform: translateY(5px) scale(0.9); }
  to { opacity: 1; transform: none; }
}

@media (prefers-reduced-motion: reduce) {
  .creation-strip-enter-active,
  .creation-strip-leave-active { transition: none; }
  .creation-strip-enter-active .creation-chip { animation: none; }
}

/* ---------- 输入框按钮 ---------- */
.action-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  border-radius: 20px;
  font-size: 13.5px;
  font-weight: 500;
  white-space: nowrap;
}

.plus-btn {
  padding: 8px;
  color: var(--text-secondary);
}

.plus-btn:hover {
  background: var(--bg-secondary);
}

.dropdown-btn {
  border: 1px solid var(--border-color);
  background: var(--bg-primary);
}

.dropdown-btn span {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dropdown-btn:hover {
  background: var(--bg-secondary);
}

.trigger-model-icon {
  width: 16px;
  height: 16px;
  border-radius: 3px;
  object-fit: contain;
}

/* ---------- 下拉通用 ---------- */
.dropdown-overlay {
  animation: dropdownIn 0.15s ease-out;
}

@keyframes dropdownIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.dropdown-panel {
  box-sizing: border-box;
  max-height: var(--dropdown-max-height, none);
  overflow-y: auto;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 16px;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.12), 0 2px 8px rgba(0, 0, 0, 0.06);
}

.dropdown-item {
  padding: 10px 14px;
  border-radius: 10px;
  font-size: 13.5px;
  color: var(--text-primary);
  cursor: pointer;
}

.dropdown-item:hover {
  background: var(--bg-hover);
}

.dropdown-item.active {
  background: rgba(16, 185, 129, 0.1);
  color: #059669;
  font-weight: 600;
}

/* ---------- 工作区下拉 ---------- */
.workspace-dropdown {
  min-width: 280px;
  max-width: 360px;
  padding: 8px;
}

.panel-search {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 4px 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-tertiary);
}

.panel-search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
}

.workspace-scroll {
  max-height: 260px;
  overflow-y: auto;
}

.workspace-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.workspace-item-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-item-path {
  max-width: 110px;
  font-size: 10.5px;
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-empty {
  padding: 22px 10px;
  text-align: center;
  color: var(--text-tertiary);
  font-size: 12.5px;
}

.item-check {
  flex-shrink: 0;
}

.workspace-del {
  display: inline-flex;
  padding: 3px;
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  border-radius: 5px;
}

.workspace-del:hover {
  background: var(--bg-hover);
  color: #ef4444;
}

.workspace-footer {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border-color);
}

.workspace-footer-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 6px;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
}

.workspace-footer-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.footer-chev {
  margin-left: auto;
  transition: transform 0.15s ease;
}

.footer-chev.open {
  transform: rotate(90deg);
}

.history-submenu {
  margin: 2px 6px 4px 22px;
  padding: 4px;
  border-left: 1px solid var(--border-color);
  max-height: 200px;
  overflow-y: auto;
}

.history-sub-item {
  font-size: 12.5px;
}

/* ---------- 模式下拉 ---------- */
.mode-dropdown {
  min-width: 150px;
  padding: 6px;
  /* 5 个模式全部展开，不设限高、不出滑块；定位工具负责把整个浮层收进视口 */
  max-height: none !important;
  overflow-y: visible !important;
}

/* ---------- 创建目标下拉 ---------- */
.create-target-btn .rec-tag,
.create-target-name .rec-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
  font-size: 11px;
  line-height: 1.4;
}

.create-target-dropdown {
  min-width: 280px;
  max-width: 340px;
  padding: 8px;
}

.create-target-hint {
  padding: 6px 10px 8px;
  font-size: 12px;
  color: var(--text-tertiary);
}

.create-target-recommend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin: 0 4px 6px;
  padding: 7px 9px;
  border-radius: 8px;
  background: rgba(16, 185, 129, 0.08);
  color: var(--text-secondary);
  font-size: 12px;
}

.create-target-recommend .rec-hits {
  color: #059669;
  font-weight: 500;
}

.create-target-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
}

.create-target-item.recommended {
  background: rgba(16, 185, 129, 0.06);
}

.create-target-icon {
  flex-shrink: 0;
  color: var(--text-secondary);
}

.create-target-text {
  flex: 1;
  min-width: 0;
}

.create-target-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-primary);
}

.create-target-desc {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-tertiary);
  line-height: 1.4;
}

/* ---------- 加号菜单 ---------- */
.plus-dropdown {
  position: relative;
  min-width: 190px;
  padding: 8px;
}

.plus-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border-radius: 9px;
  color: var(--text-primary);
  font-size: 13px;
  cursor: pointer;
}

.plus-menu-item:hover {
  background: var(--bg-secondary);
}

.plus-menu-item .sub-arrow {
  margin-left: auto;
  opacity: 0.5;
}

.plus-menu-sep {
  height: 1px;
  background: var(--border-color);
  margin: 6px 4px;
}

.plus-sub-panel {
  position: fixed;
  left: 0;
  top: 0;
  min-width: 180px;
  max-height: 340px;
  overflow-y: auto;
  padding: 8px;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.12);
}

.sub-title {
  padding: 4px 8px 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-tertiary);
}

.sub-empty {
  padding: 10px 8px;
  font-size: 12.5px;
  color: var(--text-tertiary);
}

.sub-item {
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12.5px;
  color: var(--text-primary);
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workbench-sub-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.workbench-sub-item .wb-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workbench-sub-item .wb-status {
  flex: none;
  font-size: 11px;
  color: #10b981;
}

.workbench-sub-item.active {
  background: var(--bg-hover);
}

.workbench-target-btn {
  color: var(--text-primary);
  border-color: var(--primary-color, #5B8CFF);
}

.ui-mode-btn.ui-mode-auto {
  color: var(--text-secondary);
}

.ui-mode-btn.ui-mode-force {
  color: var(--primary-color, #5B8CFF);
  border-color: var(--primary-color, #5B8CFF);
  background: rgba(91, 140, 255, 0.08);
}

.ui-mode-btn.ui-mode-off {
  opacity: 0.6;
}

.ui-mode-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.45;
}

.ui-mode-force .ui-mode-dot { opacity: 1; }
.ui-mode-off .ui-mode-dot { opacity: 0.2; }

.workbench-target-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.workbench-target-del:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.sub-item:hover {
  background: var(--bg-secondary);
}

/* ---------- 模型下拉 ---------- */
.model-dropdown {
  min-width: 340px;
  max-width: 400px;
  padding: 10px;
}

.model-search-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--border-color);
  border-radius: 9px;
  color: var(--text-tertiary);
}

.model-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
}

.model-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.arena-hint-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 4px;
  font-size: 11.5px;
  color: var(--text-tertiary);
  border-bottom: 1px solid var(--border-color);
}

.arena-count {
  color: #10b981;
  font-weight: 600;
}

.model-think-row {
  padding: 10px 2px 9px;
  border-bottom: 1px solid var(--border-color);
}

.model-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
}

.think-tabs {
  display: flex;
  gap: 2px;
  background: var(--bg-secondary);
  border-radius: 7px;
  padding: 2px;
}

.think-tab {
  padding: 4px 10px;
  border: none;
  background: transparent;
  border-radius: 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
}

.think-tab.active {
  background: var(--bg-primary);
  color: var(--text-primary);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.model-model-list {
  margin-top: 8px;
  max-height: 320px;
  overflow-y: auto;
}

.model-group-label {
  padding: 8px 6px 4px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.5px;
  color: var(--text-tertiary);
  text-transform: uppercase;
}

.model-item {
  display: flex;
  align-items: center;
  min-height: 44px;
  padding: 7px 8px;
  border-radius: 8px;
  cursor: pointer;
  gap: 9px;
}

.model-item:hover {
  background: var(--bg-secondary);
}

.model-item.active {
  background: rgba(16, 185, 129, 0.1);
}

.model-icon {
  width: 22px;
  height: 22px;
  border-radius: 5px;
  object-fit: contain;
  flex-shrink: 0;
}

.model-info {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  gap: 3px;
}

.model-name-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.model-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-ctx {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-tertiary);
  font-size: 10px;
  font-weight: 600;
}

.model-badges {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.cap-badge {
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 9.5px;
  line-height: 1.5;
  font-weight: 600;
}

.cap-vision { background: rgba(59, 130, 246, 0.12); color: #2563eb; }
.cap-reasoning { background: rgba(139, 92, 246, 0.12); color: #7c3aed; }
.cap-tools { background: rgba(16, 185, 129, 0.12); color: #059669; }
.cap-code { background: rgba(245, 158, 11, 0.12); color: #d97706; }
.cap-embedding { background: rgba(107, 114, 128, 0.12); color: #6b7280; }

.model-item.active .model-name {
  color: #059669;
}

.model-check {
  flex-shrink: 0;
}

.model-empty {
  padding: 20px 8px;
  text-align: center;
  color: var(--text-tertiary);
  font-size: 12.5px;
}

/* ---------- 新建工作区对话框 ---------- */
.ws-dialog-mask {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.35);
}

.ws-dialog {
  width: 380px;
  max-width: 92vw;
  padding: 22px;
  border-radius: 16px;
  background: var(--bg-primary);
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.2);
}

.ws-dialog-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
  margin-bottom: 16px;
}

.ws-dialog-label {
  display: block;
  font-size: 12px;
  color: var(--text-secondary);
  margin: 12px 0 6px;
}

.ws-dialog-input {
  width: 100%;
  box-sizing: border-box;
  padding: 9px 11px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 13px;
  outline: none;
}

.ws-dialog-path {
  display: flex;
  gap: 6px;
}

.ws-dialog-browse {
  flex-shrink: 0;
  width: 40px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  cursor: pointer;
}

.ws-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}

.ws-dialog-btn {
  padding: 8px 16px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 13px;
  cursor: pointer;
}

.ws-dialog-btn.primary {
  border-color: #10b981;
  background: #10b981;
  color: #fff;
}
</style>
