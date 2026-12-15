<template>
  <div
    v-if="imageSrc && !isVideoUrl(imageSrc)"
    class="chat-message-image"
    :class="{ 'chat-message-image--thumbnail': thumbnail }"
    role="button"
    tabindex="0"
    aria-label="放大檢視圖片"
    aria-haspopup="dialog"
    :aria-expanded="previewVisible"
    title="點擊放大圖片"
    @keydown.enter.prevent="previewVisible = true"
    @keydown.space.prevent="previewVisible = true"
  >
    <AntImage
      :src="imageSrc"
      :alt="alt || '聊天圖片'"
      :preview="{ visible: previewVisible, onVisibleChange: updatePreviewVisible }"
    >
      <template #previewMask>
        <span class="chat-message-image__hint">
          <ZoomInOutlined aria-hidden="true" />
          <span v-if="!thumbnail">放大檢視</span>
        </span>
      </template>
    </AntImage>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Image as AntImage } from 'ant-design-vue'
import { ZoomInOutlined } from '@antdv-next/icons'
import { isVideoUrl, toImageSrc } from '~/utils/chatMessageDisplay'

const props = withDefaults(defineProps<{
  src?: string | null
  alt?: string
  thumbnail?: boolean
}>(), {
  src: null,
  alt: '',
  thumbnail: false
})

const imageSrc = computed(() => toImageSrc(props.src || undefined))
const previewVisible = ref(false)
const updatePreviewVisible = (visible: boolean) => { previewVisible.value = visible }

// 切換聊天或訊息圖片時，不繼續顯示上一張的預覽。
watch(imageSrc, () => { previewVisible.value = false })
</script>

<style scoped lang="scss">
.chat-message-image {
  display: inline-block;
  max-width: min(300px, 100%);
  vertical-align: middle;
  cursor: zoom-in;

  &:focus-visible {
    outline: 3px solid #667eea;
    outline-offset: 3px;
  }

  :deep(.ant-image) {
    display: block;
    max-width: 100%;
    border-radius: inherit;
    overflow: hidden;
  }

  :deep(.ant-image-img) {
    display: block;
    width: auto;
    max-width: 100%;
    max-height: 300px;
    object-fit: contain;
  }

  :deep(.ant-image-mask) {
    cursor: zoom-in;
  }
}

.chat-message-image--thumbnail {
  flex-shrink: 0;

  :deep(.ant-image),
  :deep(.ant-image-img) {
    width: 100%;
    height: 100%;
  }

  :deep(.ant-image-img) {
    object-fit: cover;
  }
}

.chat-message-image__hint {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
</style>