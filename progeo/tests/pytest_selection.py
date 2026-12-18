"""Functional markers and opt-in selection of failed tests and dependents."""

from pathlib import Path

import pytest

AREA_MODULES = {
    "access": """
        access_and_login_links migration_invites legacy_users account_clusters access_scoping_api account_db admin_lists
        admin_measure_events admin_usability authentication_order
        button_permissions location_access location_invites location_min_and_customer_admin location_selection
        module_permissions_as_user monitoring_auth oidc permission_version rechte_api site_photos
        staff_admin_api staff_bulk_permissions staff_impersonation staff_user_qr_codes user_management_security user_profile
        user_profile_actions login_throttle password_change_link pattern_login
        vault_protocol vault_keys vault_sharing vault_items vault_zero_knowledge vault_audit vault_activity vault_browser_client
    """,
    "alarms": """
        admin_overview_and_test_notification alarm_archive_split alarm_episodes alarm_evaluation_and_check alarm_thresholds_unit
        alarm_overview_api alarm_report_api alarm_severity_and_clusters escalations_api help_requests suspicion_clusters
        suspicion_segments
        threshold_fine_tune cleanup_alarms_command measure_events_core measure_events_store measure_events_api measure_events_export
        measure_events_scan measure_events_manual measure_events_points measure_events_corrupt measure_events_funnel
        measure_events_link measure_events_fastpaths measure_events_scenes measure_events_training measure_events_display
        outdoor_climate
    """,
    "backups": """
        backup_download backup_reload backup_transfer dbbackup_connector import_live_backup restore_backups
        sync_backups
    """,
    "databases": """
        admin_db_switch adv_migrate database_usage drop_samples_migration handle_all_dbs
        legacy_file_migration location_merge merge_duplicate_locations project_db_move project_dbs pytest_database_setup pytest_selection
        relink_locations_command router_regressions split_views sync_default_skipping wipe_project_databases
    """,
    "demo": "demo_account_areas demo_view e2e_accounts",
    "devices": """
        controller_qrcodes controller_wifi device_commands device_thresholds device_legacy_query legacy_query_token
        device_lorawan device_overview measure_overlaps device_provisioning device_statistics_api device_sms device_status_job m5_device
        find_shared_device_hashes legacy_query_guard
        firmware_update firmware_upload router_firmware manusensor dm_orders production production_overview server_time werk_app
        modules module_access module_configs module_uploads
        flasher_routers flasher_profiles flasher_admin flasher_assignments flasher_language flasher_photos
        flasher_provisioned flasher_reports
    """,
    "exports": "exports lageplan_export",
    "integrations": """
        airtable_dm_sensors airtable_device_configs airtable_locations airtable_fill_missing airtable_flag
        cad_import data_transfer_api interface_api
        legacy_gprs legacy_climate_null legacy_gprs_port gprs_state sensor_count_from_samples legacy_gprs_config dragino
        atom_bridge dragino_ingest dragino_onboarding dragino_alarms dragino_compare dragino_receiver
        geobase_endpoints geobase_import
        hardware_from_project_type
        klemmliste klemmliste_import klemmliste_lists
        matrix_account_sync mcp_server modbus_tcp node_sync
    """,
    "locations": """
        auto_lageplans customer_project_nr location_change_account drop_is_plans favorites_api login_warmup koords_to_points lageplan_edit
        location_admin location_geo_and_admin_api
        location_timeline_and_measurepoints measurepoints_api plan_detect plan_detect_api dm_transfer plan_meters plan_ocr
        location_language_abroad location_readiness plan_cables auto_repair readiness_qa screen_review screen_review_elements
        screen_review_fetch rain_events status_api location_status_live auto_heat_limits plan_resolution objekt_tab
        verwaltung_overview_perf project_portal device_kinds device_inputs mx_va_plan
    """,
    "measurements": """
        archived_measurements catch_up_legacy_files climate_heatmap evaluate_measurement heatmap_cache heatmap_field
        heatmap_peak_events heatmap_peak_history heatmap_slices heatmap_video
        heat_limitations_api location_climate measurement_history noise_profiles sensor_mapping setting_changes
    """,
    "notifications": """
        bounces_and_notifications notification_cases notification_timeline email_and_sms_helpers measurement_notice messenger matrix_setup
        outbound test_mail_command smtp_servers whatsapp_webhook
    """,
    "operations": """
        activity activity_sessions celery_schedule clear_logs debug_guard debug_toolbar logout_everyone rotate_secrets config_secrets
        encryption deployment_settings docker_agent docker_api health logging_handler log_stream metrics
        periodic_task_skipping request_params numeric_pk_routes task_config_errors storage_info
    """,
}

_MODULE_AREAS = {
    f"test_{module}.py": area
    for area, modules in AREA_MODULES.items()
    for module in modules.split()
}
_HTTP_FIXTURES = {"api_client", "api_client_with_credentials", "client", "admin_client"}


def pytest_addoption(parser):
    parser.getgroup("test selection").addoption(
        "--failed-dependents",
        action="store_true",
        help="run cached failures and their explicitly declared downstream dependents",
    )


def _dependencies(item):
    for marker in item.iter_markers("depends_on"):
        if marker.kwargs or not marker.args or not all(
            isinstance(nodeid, str) and nodeid for nodeid in marker.args
        ):
            raise pytest.UsageError(
                f"{item.nodeid}: depends_on requires one or more nonempty node ID strings"
            )
        yield from marker.args


@pytest.hookimpl(tryfirst=True)
def pytest_collection_modifyitems(config, items):
    for item in items:
        area = _MODULE_AREAS.get(Path(str(item.path)).name)
        if area:
            item.add_marker(getattr(pytest.mark, area))
        if _HTTP_FIXTURES.intersection(item.fixturenames):
            item.add_marker(pytest.mark.http_client)

    if not config.getoption("--failed-dependents"):
        return
    if config.getoption("lf") or config.getoption("failedfirst"):
        raise pytest.UsageError("--failed-dependents cannot be combined with --lf or --ff")

    last_failed = config.cache.get("cache/lastfailed", {})
    if not last_failed:
        raise pytest.UsageError("--failed-dependents: no cached failures; run tests first")
    failed_ids = {nodeid for nodeid, failed in last_failed.items() if failed}
    dependencies = {item.nodeid: set(_dependencies(item)) for item in items}
    selected = {
        item.nodeid
        for item in items
        if any(item.nodeid == failed or item.nodeid.startswith(failed + "::") for failed in failed_ids)
    }
    if not selected:
        raise pytest.UsageError("--failed-dependents: cached failures are not in the collected tests")

    while True:
        downstream = {nodeid for nodeid, upstream in dependencies.items() if upstream & selected}
        expanded = selected | downstream
        if expanded == selected:
            break
        selected = expanded

    kept = [item for item in items if item.nodeid in selected]
    deselected = [item for item in items if item.nodeid not in selected]
    if deselected:
        config.hook.pytest_deselected(items=deselected)
    items[:] = kept
