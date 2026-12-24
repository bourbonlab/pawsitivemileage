package app.pawsitivemileage.ui

import app.pawsitivemileage.api.generated.models.Fillup
import app.pawsitivemileage.api.generated.models.MaintenanceRecord
import app.pawsitivemileage.data.Attachment

/** The most files a record can have (MAX_RECEIPT_FILES in packages/contracts) */
const val MAX_RECORD_FILES = 20

/** A photo or document on a saved record */
data class RecordFile(val key: String, val url: String?) {
    /** The name it was uploaded with: keys end in `{ulid}-{name}`, or just the name on some older ones */
    val name: String get() = key.substringAfterLast('/').replace(Regex("^[0-9A-HJKMNP-TV-Z]{26}-"), "")
    val isImage: Boolean get() = key.substringAfterLast('.', "").lowercase() in setOf("jpg", "jpeg", "png", "webp", "heic", "gif")
}

fun Fillup.files() = recordFiles(receiptPhotoKeys, receiptPhotoUrls, receiptPhotoKey, receiptPhotoUrl)
fun MaintenanceRecord.files() = recordFiles(receiptPhotoKeys, receiptPhotoUrls, receiptPhotoKey, receiptPhotoUrl)

/** Offline copies saved by an older app version have only the single key */
private fun recordFiles(keys: List<String>?, urls: List<String>?, key: String?, url: String?): List<RecordFile> =
    keys?.mapIndexed { i, k -> RecordFile(k, urls?.getOrNull(i)) } ?: listOfNotNull(key?.let { RecordFile(it, url) })

/** "3 files", or null when there are none */
fun fileCount(count: Int): String? = when (count) {
    0 -> null
    1 -> "1 file"
    else -> "$count files"
}

/** What happens to a record's files when the form is saved */
data class FilesState(
    val existing: List<RecordFile> = emptyList(),
    /** Keys of existing files to delete with the save */
    val removed: Set<String> = emptySet(),
    /** Files picked or taken on this screen; uploaded after the save (queued if offline) */
    val added: List<Attachment> = emptyList(),
) {
    val keptKeys: List<String> get() = existing.map { it.key }.filterNot { it in removed }
    val room: Int get() = MAX_RECORD_FILES - keptKeys.size - added.size
}
