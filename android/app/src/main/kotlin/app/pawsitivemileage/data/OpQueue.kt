package app.pawsitivemileage.data

import app.pawsitivemileage.api.ApiClient
import app.pawsitivemileage.api.UpdateBodyConverterFactory
import app.pawsitivemileage.api.call
import app.pawsitivemileage.api.generated.models.FillupCreate
import app.pawsitivemileage.api.generated.models.FillupUpdate
import app.pawsitivemileage.api.generated.models.MaintenanceCreate
import app.pawsitivemileage.api.generated.models.MaintenanceUpdate
import app.pawsitivemileage.api.generated.models.UploadType
import app.pawsitivemileage.sync.SyncOutcome
import kotlinx.coroutines.flow.Flow
import java.io.File
import java.util.UUID

/**
 * Everything created on the device goes through here, so entering a fill-up, a maintenance
 * record or a photo never needs a connection (#24, #38). [sync] sends the queue in order.
 */
class OpQueue(
    private val api: () -> ApiClient,
    private val dao: PendingOpDao,
    private val uploader: Uploader,
    private val scheduleSync: () -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    fun pending(vehicleId: String): Flow<List<PendingOp>> = dao.observe(vehicleId)

    suspend fun addFillup(vehicleId: String, body: FillupCreate, files: List<Attachment> = emptyList()): String =
        enqueue(OpKind.FILLUP_CREATE, vehicleId, ApiClient.json.encodeToString(FillupCreate.serializer(), body), null, files)

    suspend fun addMaintenance(vehicleId: String, body: MaintenanceCreate, files: List<Attachment> = emptyList()): String =
        enqueue(OpKind.MAINTENANCE_CREATE, vehicleId, ApiClient.json.encodeToString(MaintenanceCreate.serializer(), body), null, files)

    /** Add files to a fill-up or maintenance record that already exists */
    suspend fun attachFiles(kind: OpKind, vehicleId: String, recordId: String, files: List<Attachment>): String {
        require(kind == OpKind.FILLUP_RECEIPT || kind == OpKind.MAINTENANCE_RECEIPT)
        return enqueue(kind, vehicleId, "", recordId, files)
    }

    /** Drop everything queued, with its files (account deletion) */
    suspend fun clear() {
        dao.all().forEach(::deleteFiles)
        dao.deleteAll()
    }

    suspend fun discard(id: String) {
        dao.get(id)?.let(::deleteFiles)
        dao.delete(id)
    }

    private fun deleteFiles(op: PendingOp) = op.files.forEach { File(it.path).delete() }

    private suspend fun enqueue(kind: OpKind, vehicleId: String, body: String, targetId: String?, files: List<Attachment>): String {
        val id = UUID.randomUUID().toString()
        val queued = files.map { QueuedFile(it.path, it.contentType, it.name) }
        dao.insert(PendingOp(id = id, kind = kind, vehicleId = vehicleId, body = body, createdAt = now(), targetId = targetId, files = queued))
        scheduleSync()
        return id
    }

    /**
     * Send every unsent operation once, oldest first. Returns true when something should be
     * retried later. Operations that keep failing transiently are given up on after [MAX_ATTEMPTS].
     */
    suspend fun sync(): Boolean {
        var retry = false
        for (op in dao.unsent()) {
            val error = runCatching { send(op) }.exceptionOrNull()
            when (SyncOutcome.of(error)) {
                SyncOutcome.DONE -> {
                    deleteFiles(op)
                    dao.delete(op.id)
                }
                SyncOutcome.FAILED -> dao.markFailed(op.id, error?.message ?: "Rejected by the server")
                SyncOutcome.RETRY -> {
                    dao.countAttempt(op.id)
                    if (op.attempts + 1 >= MAX_ATTEMPTS) dao.markFailed(op.id, "Couldn't send after $MAX_ATTEMPTS tries: ${error?.message}")
                    else retry = true
                }
            }
        }
        return retry
    }

    private suspend fun send(op: PendingOp) {
        val keys = upload(op).ifEmpty { null }
        val client = api()
        when (op.kind) {
            OpKind.FILLUP_CREATE -> {
                val body = ApiClient.json.decodeFromString(FillupCreate.serializer(), op.body)
                call { client.fillups.createFillup(op.vehicleId, body.copy(receiptPhotoKeys = keys), idempotencyKey = op.id) }
            }
            OpKind.MAINTENANCE_CREATE -> {
                val body = ApiClient.json.decodeFromString(MaintenanceCreate.serializer(), op.body)
                call { client.maintenance.createMaintenance(op.vehicleId, body.copy(receiptPhotoKeys = keys), idempotencyKey = op.id) }
            }
            // Only adds the files; everything else on the record stays as it is on the server
            OpKind.FILLUP_RECEIPT -> call {
                client.fillups.updateFillup(op.vehicleId, op.targetId!!, UpdateBodyConverterFactory.partial(FillupUpdate(addReceiptPhotoKeys = keys)))
            }
            OpKind.MAINTENANCE_RECEIPT -> call {
                client.maintenance.updateMaintenance(op.vehicleId, op.targetId!!, UpdateBodyConverterFactory.partial(MaintenanceUpdate(addReceiptPhotoKeys = keys)))
            }
        }
    }

    /** Upload the files that aren't yet, saving each key so that a retry continues from there */
    private suspend fun upload(op: PendingOp): List<String> {
        val files = op.files.toMutableList()
        for ((i, file) in op.files.withIndex()) {
            if (file.uploadedKey != null) continue
            files[i] = file.copy(uploadedKey = uploader.upload(op.vehicleId, UploadType.RECEIPT_PHOTO, Attachment(file.path, file.contentType, file.name)))
            dao.setFiles(op.id, files.toList())
        }
        return files.mapNotNull { it.uploadedKey }
    }

    companion object {
        const val MAX_ATTEMPTS = 25
    }
}
