import { CollectionAccess, PermissionsAction } from '@directus/types';
import { defineStore } from 'pinia';
import { useUserStore } from '../stores/user';
import api from '@/api';

export const usePermissionsStore = defineStore({
	id: 'permissionsStore',
	state: () => ({
		permissions: {} as CollectionAccess,
		/**
		 * Increments every time the permission snapshot is (re)hydrated. Consumers such as the
		 * insights dashboard watch this to invalidate data fetched under an older snapshot, so
		 * revoking collection access can't leave stale cached data on screen.
		 */
		version: 0,
	}),
	actions: {
		async hydrate() {
			const response = await api.get('/permissions/me');
			this.permissions = response.data.data as CollectionAccess;
			this.version += 1;
		},
		dehydrate() {
			this.$reset();
		},
		getPermission(collection: string, action: PermissionsAction) {
			return this.permissions[collection]?.[action] ?? null;
		},
		hasPermission(collection: string, action: PermissionsAction) {
			const userStore = useUserStore();

			if (userStore.isAdmin) return true;

			return (this.getPermission(collection, action)?.access ?? 'none') !== 'none';
		},
	},
});
