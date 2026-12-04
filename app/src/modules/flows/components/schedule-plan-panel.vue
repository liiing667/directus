<script setup lang="ts">
import type { FlowRaw } from '@directus/types';
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import api from '@/api';
import { formatDate } from '@/utils/format-date';

type ScheduleCursor = {
	schedule_version: string;
	cursor_slot: string;
	cursor_at: string;
	next_run_at: string | null;
	run_count: number;
	last_run_at: string | null;
};

type SchedulePlan = {
	cron: string;
	timezone: string | null;
	server_timezone: string;
	next_run_at: string | null;
	cursor: ScheduleCursor | null;
};

const props = defineProps<{
	flow: FlowRaw;
}>();

const { t } = useI18n();

const plan = ref<SchedulePlan | null>(null);
const loading = ref(false);
let refreshTimer: ReturnType<typeof setInterval> | undefined;

async function refresh(): Promise<void> {
	if (!props.flow.id) return;

	loading.value = true;

	try {
		const response = await api.get<{ data: SchedulePlan }>(`/flows/${props.flow.id}/schedule-plan`);
		plan.value = response.data.data;
	} catch {
		plan.value = null;
	} finally {
		loading.value = false;
	}
}

function formatTimestamp(value: string | null | undefined): string {
	if (!value) return '--';

	return formatDate(value, {
		type: 'timestamp',
		includeSeconds: true,
		use24: true,
		tz: plan.value?.timezone ?? undefined,
	});
}

function formatSlot(slot: string | null | undefined): string {
	return slot ? slot.replace('T', ' ') : '--';
}

onMounted(() => {
	void refresh();
	refreshTimer = setInterval(() => void refresh(), 10_000);
});

onUnmounted(() => {
	if (refreshTimer) clearInterval(refreshTimer);
});

watch(
	() => [props.flow.id, props.flow.status, props.flow.options?.['cron'], props.flow.options?.['timezone']],
	() => void refresh(),
);
</script>

<template>
	<div class="schedule-plan" :aria-label="t('triggers.schedule.plan_title')">
		<div class="plan-heading">
			<span>{{ t('triggers.schedule.plan_title') }}</span>
			<button type="button" class="refresh-button" :disabled="loading" @click="refresh">
				{{ t('triggers.schedule.refresh_plan') }}
			</button>
		</div>

		<dl class="plan-list">
			<div>
				<dt>{{ t('triggers.schedule.next_run') }}</dt>
				<dd>{{ formatTimestamp(plan?.next_run_at) }}</dd>
			</div>
			<div>
				<dt>{{ t('triggers.schedule.timezone') }}</dt>
				<dd>{{ plan?.timezone || plan?.server_timezone || t('triggers.schedule.server_timezone') }}</dd>
			</div>
			<div>
				<dt>{{ t('triggers.schedule.cursor_slot') }}</dt>
				<dd>{{ formatSlot(plan?.cursor?.cursor_slot) }}</dd>
			</div>
			<div>
				<dt>{{ t('triggers.schedule.scheduled_runs') }}</dt>
				<dd>{{ plan?.cursor?.run_count ?? 0 }}</dd>
			</div>
			<div>
				<dt>{{ t('triggers.schedule.last_claimed_at') }}</dt>
				<dd>{{ formatTimestamp(plan?.cursor?.last_run_at) }}</dd>
			</div>
		</dl>

		<p v-if="props.flow.status === 'inactive'" class="paused-note">
			{{ t('triggers.schedule.paused_note') }}
		</p>
	</div>
</template>

<style lang="scss" scoped>
.schedule-plan {
	margin-block-start: 0.625rem;
	padding: 0.625rem;
	border: var(--border-width) solid var(--theme--border-color-subdued);
	border-radius: var(--border-radius);
	background-color: var(--theme--background-subdued);

	.plan-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-block-end: 0.5rem;
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--theme--foreground-subdued);
	}

	.refresh-button {
		padding: 0;
		border: 0;
		background: none;
		color: var(--theme--primary);
		font-size: 0.6875rem;
		cursor: pointer;

		&:disabled {
			cursor: wait;
			opacity: 0.6;
		}
	}

	.plan-list {
		margin: 0;

		> div {
			display: flex;
			flex-wrap: wrap;
			align-items: baseline;
			gap: 0.25rem 0.5rem;
			margin-block-end: 0.3125rem;
		}

		dt {
			flex-basis: 100%;
			color: var(--theme--foreground-subdued);
			font-size: 0.6875rem;
		}

		dd {
			margin: 0;
			font-family: var(--theme--fonts--monospace--font-family);
			font-size: 0.75rem;
			overflow-wrap: anywhere;
		}
	}

	.paused-note {
		margin: 0.5rem 0 0;
		color: var(--theme--secondary);
		font-size: 0.75rem;
	}
}
</style>
