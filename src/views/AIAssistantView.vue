<template>
  <div class="ai-assistant-view">
    <AIAssistantPanel />
  </div>
</template>

<script setup>
import AIAssistantPanel from '@/components/ai/AIAssistantPanel.vue'
</script>

<style lang="scss" scoped>
.ai-assistant-view {
  flex: 1;
  min-height: 0;
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
</style>
