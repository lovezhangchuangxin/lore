<script setup lang="ts">
import { computed } from "vue";

import type {
  BookSummary,
  ChapterSummary,
  DirectorySummary,
  DocumentSummary,
  SafActions,
} from "@loreapp/host";

import { getWorkbenchRuntime } from "../../runtime";
import {
  actionsFor,
  hasActions,
  bookTarget,
  chapterTarget,
  volumeTarget,
  type EntryTarget,
  type EntryActionGroup,
} from "../../workbench/actions";
import { bookChapterCount } from "../../workbench/tree";
import MobileFileTools from "./MobileFileTools.vue";
import MobileEmptyFolder from "./MobileEmptyFolder.vue";
import MobileEntryRow from "./MobileEntryRow.vue";
import MobileFileList from "./MobileFileList.vue";
import MobileSectionTabs from "./MobileSectionTabs.vue";
import MobileTopbar from "./MobileTopbar.vue";
import UiButton from "../ui/UiButton.vue";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{ allowed?: SafActions; book: BookSummary; busy: boolean }>();
const section = defineModel<"manuscript" | "materials">("section", { required: true });
const emit = defineEmits<{
  back: [];
  continue: [];
  openChapter: [chapter: ChapterSummary];
  openFolder: [folder: DirectorySummary];
  openDocument: [document: DocumentSummary];
  action: [target: EntryTarget, group?: EntryActionGroup];
  create: [target: EntryTarget, id: string];
}>();

const { SlotList } = getWorkbenchRuntime().slots;
const tabs = [
  { id: "manuscript", label: "正文" },
  { id: "materials", label: "资料" },
] as const;
const target = computed(() => bookTarget(props.book));
const actions = computed(() => actionsFor(target.value, props.allowed));
const canCreateChapter = computed(() => actions.value.some(({ id }) => id === "new-chapter"));
const hasFiles = computed(() => !!(props.book.directories.length || props.book.documents.length));
const chapterCount = computed(() => bookChapterCount(props.book));
const chapterGroups = computed(() => {
  const { chapters, volumes } = props.book;
  const groups = volumes.map((volume) => ({ volume, chapters: volume.chapters }));
  return chapters.length ? [{ volume: null, chapters }, ...groups] : groups;
});
</script>

<template>
  <MobileTopbar
    class="lore-folder-topbar lore-book-topbar"
    :title="book.name"
    back-label="返回书库"
    @back="emit('back')"
  >
    <MobileFileTools
      v-if="section === 'materials'"
      :target="target"
      :allowed="allowed"
      :busy="busy"
      :has-files="hasFiles"
      @action="(entry, group) => emit('action', entry, group)"
    />
    <UiIconButton
      v-else-if="actions.length"
      label="书操作"
      opens-dialog
      :disabled="busy"
      @click="emit('action', target)"
    >
      <UiIcon name="more-horizontal" :size="23" />
    </UiIconButton>
  </MobileTopbar>
  <MobileSectionTabs v-model="section" prefix="lore-book" label="书籍内容" :tabs="tabs" />
  <main class="lore-mobile-page lore-library-page lore-book-page">
    <section
      id="lore-book-manuscript"
      role="tabpanel"
      aria-labelledby="lore-book-manuscript-tab"
      :hidden="section !== 'manuscript'"
    >
      <template v-if="section === 'manuscript'">
        <div v-if="chapterCount" class="lore-book-actions">
          <h2>目录 <span>{{ chapterCount }} 章</span></h2>
          <UiButton
            v-if="canCreateChapter"
            variant="secondary"
            :disabled="busy"
            @click="emit('create', target, 'new-chapter')"
            >新建章节</UiButton
          >
          <UiButton variant="primary" :disabled="busy" @click="emit('continue')">继续写作</UiButton>
        </div>
        <div v-else class="lore-library-empty" :class="{ 'has-volumes': book.volumes.length }">
          <p>暂无章节</p>
          <UiButton
            v-if="canCreateChapter"
            variant="primary"
            :disabled="busy"
            @click="emit('create', target, 'new-chapter')"
            >新建第一章</UiButton
          >
        </div>
        <div
          v-for="{ volume, chapters } in chapterGroups"
          :key="volume?.relPath ?? book.relPath"
          class="lore-mobile-volume"
        >
          <div v-if="volume" class="lore-mobile-volume-head" :data-path="volume.relPath">
            <h3>{{ volume.name }}</h3>
            <UiIconButton
              v-if="hasActions(allowed, volume.relPath)"
              :disabled="busy"
              label="更多操作"
              :title="'更多操作：' + volume.name"
              opens-dialog
              @click="emit('action', volumeTarget(book, volume.name, volume.relPath))"
            >
              <UiIcon name="more-horizontal" :size="18" />
            </UiIconButton>
          </div>
          <ul
            v-if="chapters.length"
            class="lore-mobile-chapter-list"
            :aria-label="volume?.name ?? '未分卷章节'"
          >
            <MobileEntryRow
              v-for="chapter in chapters"
              :key="chapter.relPath"
              :label="chapter.title"
              :action-disabled="busy"
              :action-label="hasActions(allowed, chapter.relPath) ? '更多操作' : ''"
              :action-title="'更多操作：' + chapter.title"
              @select="emit('openChapter', chapter)"
              @action="emit('action', chapterTarget(chapter))"
            />
          </ul>
        </div>
      </template>
    </section>
    <section
      id="lore-book-materials"
      role="tabpanel"
      aria-labelledby="lore-book-materials-tab"
      :hidden="section !== 'materials'"
    >
      <MobileFileList
        v-if="section === 'materials' && hasFiles"
        :entries="book"
        :busy="busy"
        :allowed="allowed"
        @open-folder="emit('openFolder', $event)"
        @open-document="emit('openDocument', $event)"
        @action="emit('action', $event)"
      />
      <MobileEmptyFolder
        v-else-if="section === 'materials'"
        :target="target"
        :allowed="allowed"
        :busy="busy"
        @create="emit('create', target, $event)"
      />
    </section>
    <SlotList
      name="book.page.sections"
      :slot-props="{ bookRelPath: book.relPath, bookName: book.name }"
    />
  </main>
</template>
