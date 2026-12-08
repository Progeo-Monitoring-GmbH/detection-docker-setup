type PermissionGroup = {
  id: string;
  labelKey: string;
  permissions: string[];
  presets: Record<string, string[]>;
};

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    id: 'locations',
    labelKey: 'staff_permission_group_locations',
    permissions: [
      'module_locations_enabled',
      'module_locations_edit',
      'module_locations_delete',
      'module_locations_selectable',
      'module_locations_mergable',
      'module_locations_django_edit',
      'module_locations_django_delete',
    ],
    presets: {
      none: [],
      viewer: ['module_locations_enabled'],
      manager: [
        'module_locations_enabled',
        'module_locations_edit',
        'module_locations_selectable',
      ],
      admin: [
        'module_locations_enabled',
        'module_locations_edit',
        'module_locations_delete',
        'module_locations_selectable',
        'module_locations_mergable',
      ],
    },
  },
  {
    id: 'devices',
    labelKey: 'staff_permission_group_devices',
    permissions: [
      'module_devices_enabled',
      'module_devices_edit',
      'module_devices_delete',
      'module_devices_provision',
      'module_devices_commands',
      // The manuSensor app (re-measuring dm sensors on site) - granted on purpose, in no preset.
      'module_manusensor_enabled',
      // The LUA Flasher app (routers, device profiles; docs/specs/lua_flasher.md) and
      // reading the router passwords it stored - granted on purpose, in no preset.
      'module_flasher_enabled',
      'module_routers_credentials',
    ],
    presets: {
      none: [],
      viewer: ['module_devices_enabled'],
      operator: [
        'module_devices_enabled',
        'module_devices_edit',
        'module_devices_commands',
      ],
      admin: [
        'module_devices_enabled',
        'module_devices_edit',
        'module_devices_delete',
        'module_devices_provision',
        'module_devices_commands',
      ],
    },
  },
  {
    id: 'monitoring',
    labelKey: 'staff_permission_group_monitoring',
    permissions: [
      'module_measurements_enabled',
      'module_imei_enabled',
      // The full heatmaps (heat, frame slider, peaks) - without it the plan
      // shows only the Verdachtsstellen. Granted on purpose, in no preset.
      'module_heatmap_advanced',
      // The status page's Zeitreihe tab and Verdachtsstellen panel (new users
      // get both).
      'module_status_timeseries_enabled',
      'module_status_sus_leaks_enabled',
    ],
    presets: {
      none: [],
      measurements: [
        'module_measurements_enabled',
        'module_status_timeseries_enabled',
        'module_status_sus_leaks_enabled',
      ],
      full: [
        'module_measurements_enabled',
        'module_imei_enabled',
        'module_status_timeseries_enabled',
        'module_status_sus_leaks_enabled',
      ],
    },
  },
  {
    id: 'administration',
    labelKey: 'staff_permission_group_administration',
    permissions: [
      'module_admin_enabled',
      'module_admin_storage',
      'module_admin_lageplan_export',
      'module_admin_logs',
      'module_admin_staff_enabled',
      'module_admin_insights',
      'module_admin_screen_review',
      'module_admin_panel',
      'module_admin_thresholds',
      'module_backup_enabled',
      'module_backup_delete',
    ],
    presets: {
      none: [],
      admin: [
        'module_admin_enabled',
        'module_admin_storage',
        'module_admin_lageplan_export',
        'module_admin_logs',
        'module_admin_staff_enabled',
        'module_admin_insights',
        'module_admin_screen_review',
        'module_admin_panel',
        'module_admin_thresholds',
        'module_backup_enabled',
      ],
    },
  },
  {
    id: 'users',
    labelKey: 'staff_permission_group_users',
    permissions: [
      'module_customer_admin_enabled',
      'module_user_add',
      'module_user_invitable',
      'module_user_disability',
      'module_user_erasability',
      'module_user_revokable',
      'module_user_copy_permissions',
    ],
    presets: {
      none: [],
      viewer: ['module_user_invitable'],
      manager: [
        'module_customer_admin_enabled',
        'module_user_add',
        'module_user_invitable',
        'module_user_erasability',
      ],
      admin: [
        'module_customer_admin_enabled',
        'module_user_add',
        'module_user_invitable',
        'module_user_disability',
        'module_user_erasability',
        'module_user_revokable',
      ],
    },
  },
  {
    id: 'notifications',
    labelKey: 'staff_permission_group_notifications',
    permissions: [
      'module_notifications_enabled',
      'module_notifications_edit',
      'module_notifications_add',
    ],
    presets: {
      none: [],
      viewer: ['module_notifications_enabled'],
      manager: [
        'module_notifications_enabled',
        'module_notifications_edit',
        'module_notifications_add',
      ],
    },
  },
  {
    id: 'interfaces',
    labelKey: 'staff_permission_group_interfaces',
    permissions: [
      'module_interface_enabled',
      'module_interface_smtp_enabled',
      'module_interface_smtp_edit',
      'module_interface_modbus_enabled',
      'module_interface_modbus_edit',
      'module_interface_sms_enabled',
      'module_interface_sms_edit',
    ],
    presets: {
      none: [],
      viewer: [
        'module_interface_enabled',
        'module_interface_smtp_enabled',
        'module_interface_modbus_enabled',
        'module_interface_sms_enabled',
      ],
      manager: [
        'module_interface_enabled',
        'module_interface_smtp_enabled',
        'module_interface_smtp_edit',
        'module_interface_modbus_enabled',
        'module_interface_modbus_edit',
        'module_interface_sms_enabled',
        'module_interface_sms_edit',
      ],
    },
  },
  {
    id: 'other',
    labelKey: 'staff_permission_group_other',
    permissions: [
      'module_navbar_enabled',
      'module_docker_enabled',
      'module_testsuite_enabled',
      'module_demo_enabled',
      'module_profile_mail_edit',
      'module_profile_qr_code',
      'module_escalations_enabled',
      'module_reports_enabled',
      'module_alarms_enabled',
      // The floating "Report a bug" - with a comment, without the screen review.
      'module_bugreport_enabled',
      // The password manager (progeo/vault, docs/specs/password_manager.md): using
      // it, creating shared vaults, administering members and the audit log -
      // granted on purpose, in no preset.
      'module_vault_enabled',
      'module_vault_share',
      'module_vault_admin',
    ],
    presets: {
      none: [],
      basic: ['module_navbar_enabled', 'module_profile_mail_edit'],
      full: [
        'module_navbar_enabled',
        'module_profile_mail_edit',
        'module_testsuite_enabled',
        'module_demo_enabled',
        'module_docker_enabled',
      ],
    },
  },
  {
    // What the app may show - granted by hand, no other permission implies them.
    id: 'app',
    labelKey: 'staff_permission_group_app',
    permissions: [
      'module_app_smartex_enabled',
      'module_app_m5_enabled',
      'module_app_router_enabled',
      'module_app_control_enabled',
      'module_app_bugreport_enabled',
    ],
    presets: {
      none: [],
      full: [
        'module_app_smartex_enabled',
        'module_app_m5_enabled',
        'module_app_router_enabled',
        'module_app_control_enabled',
        'module_app_bugreport_enabled',
      ],
    },
  },
];

/**
 * What the permission editor shows: only the permissions the editor may grant
 * (the others aren't shown at all - a customer admin grants only what they
 * hold), in their groups - a group without any is left out - and the rest
 * under "Other".
 */
export const grantablePermissionGroups = <T extends { code: string }>(
  definitions: T[],
  grantableCodes: string[],
) => {
  const grantable = new Set(grantableCodes);
  const shown = definitions.filter((definition) =>
    grantable.has(definition.code),
  );
  const grouped = new Set(
    PERMISSION_GROUPS.flatMap((group) => group.permissions),
  );
  return {
    shown,
    groups: PERMISSION_GROUPS.map((group) => ({
      ...group,
      definitions: shown.filter((definition) =>
        group.permissions.includes(definition.code),
      ),
    })).filter((group) => group.definitions.length > 0),
    ungrouped: shown.filter((definition) => !grouped.has(definition.code)),
  };
};

export const applyPermissionPreset = (
  current: string[],
  group: PermissionGroup,
  preset: string,
  grantableCodes: string[],
): string[] => {
  const groupCodes = new Set(group.permissions);
  const grantable = new Set(grantableCodes);
  const presetCodes = group.presets[preset] ?? [];
  return [
    ...current.filter((code) => !groupCodes.has(code) || !grantable.has(code)),
    ...presetCodes.filter(
      (code) => groupCodes.has(code) && grantable.has(code),
    ),
  ];
};

export const selectedPermissionPreset = (
  current: string[],
  group: PermissionGroup,
  grantableCodes: string[],
): string => {
  const groupCodes = new Set(group.permissions);
  const grantable = new Set(grantableCodes);
  const selected = new Set(
    current.filter((code) => groupCodes.has(code) && grantable.has(code)),
  );
  const matchingPreset = Object.entries(group.presets).find(([, codes]) => {
    const expected = new Set(codes.filter((code) => grantable.has(code)));
    return (
      selected.size === expected.size &&
      [...selected].every((code) => expected.has(code))
    );
  });
  return matchingPreset?.[0] ?? 'custom';
};

/**
 * "Berechtigungen übernehmen von": the permissions of `source` (another
 * user) for every code the editor may grant - the others stay as they are
 * (the backend would refuse them anyway). `skipped`: what `source` holds
 * but differs here and can't be granted.
 */
export const copyPermissions = (
  current: string[],
  source: string[],
  grantableCodes: string[],
): { permissions: string[]; skipped: string[] } => {
  const grantable = new Set(grantableCodes);
  const has = new Set(current);
  return {
    permissions: [
      ...current.filter((code) => !grantable.has(code)),
      ...source.filter((code) => grantable.has(code)),
    ],
    skipped: source.filter((code) => !grantable.has(code) && !has.has(code)),
  };
};

/** "Assign permissions" of several users: per code granted or taken away - a code not in it stays. */
export type BulkChanges = Record<string, 'grant' | 'revoke'>;

/** The codes to grant and to take away, sorted - the request of StaffUserBulkPermissionsView. */
export const bulkChangeLists = (changes: BulkChanges) => {
  const codes = Object.keys(changes).sort();
  return {
    grant: codes.filter((code) => changes[code] === 'grant'),
    revoke: codes.filter((code) => changes[code] === 'revoke'),
  };
};
