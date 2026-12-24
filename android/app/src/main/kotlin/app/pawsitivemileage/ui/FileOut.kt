package app.pawsitivemileage.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

private fun mimeType(file: File) = when (file.extension) {
    "csv" -> "text/csv"
    "pdf" -> "application/pdf"
    else -> "image/png"
}

/** The system's "save as" screen, with the file's name and type filled in */
private object SaveAs : ActivityResultContract<File, Uri?>() {
    override fun createIntent(context: Context, input: File) = Intent(Intent.ACTION_CREATE_DOCUMENT)
        .addCategory(Intent.CATEGORY_OPENABLE).setType(mimeType(input)).putExtra(Intent.EXTRA_TITLE, input.name)

    override fun parseResult(resultCode: Int, intent: Intent?): Uri? = intent?.data.takeIf { resultCode == Activity.RESULT_OK }
}

/** Lets the user choose where to save a file from the Outbox; `onDone` gets whether it was saved (false: cancelled or failed) */
@Composable
fun rememberSaveAs(onDone: (Boolean) -> Unit): (File) -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var path by rememberSaveable { mutableStateOf<String?>(null) }
    val launcher = rememberLauncherForActivityResult(SaveAs) { uri ->
        val file = path?.let(::File)
        scope.launch {
            onDone(
                uri != null && file != null && withContext(Dispatchers.IO) {
                    runCatching { context.contentResolver.openOutputStream(uri, "wt")!!.use { out -> file.inputStream().use { it.copyTo(out) } } }.isSuccess
                },
            )
        }
    }
    return { file -> path = file.absolutePath; launcher.launch(file) }
}

/** Hand a file from the Outbox to another app */
fun Context.share(file: File, text: String? = null) {
    val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
    val send = Intent(Intent.ACTION_SEND).setType(mimeType(file)).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    text?.let { send.putExtra(Intent.EXTRA_TEXT, it) }
    startActivity(Intent.createChooser(send, null))
}
