import { restoreBackupFile, runBackupAction, saveBackupFile } from "@core/backupActions";
import { t } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { TableRow, TableRowGroup } from "@metro/common/components";

/** The same backup as the Moggcord Mobile panel's Backup & Restore, for this settings page */
export default function Backup() {
    return <TableRowGroup title={t("Backup")}>
        <TableRow
            arrow
            label={t("Back up your settings")}
            subLabel={t("Saves a file with your settings, plugins and what you made with them")}
            icon={<TableRow.Icon source={findAssetId("DownloadIcon")!} />}
            onPress={runBackupAction(saveBackupFile)}
        />
        <TableRow
            arrow
            label={t("Restore a backup")}
            subLabel={t("Puts back the settings from a backup file")}
            icon={<TableRow.Icon source={findAssetId("UploadIcon")!} />}
            onPress={runBackupAction(restoreBackupFile)}
        />
    </TableRowGroup>;
}
