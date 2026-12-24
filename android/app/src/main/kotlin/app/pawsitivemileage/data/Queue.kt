package app.pawsitivemileage.data

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverter
import androidx.room.TypeConverters
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import app.pawsitivemileage.api.ApiClient
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer

/** What a queued operation does once it is sent */
enum class OpKind {
    /** Create a fill-up; `body` is FillupCreate JSON */
    FILLUP_CREATE,
    /** Create a maintenance record; `body` is MaintenanceCreate JSON */
    MAINTENANCE_CREATE,
    /** Attach files to an existing fill-up (`targetId` = fillupId) */
    FILLUP_RECEIPT,
    /** Attach files to an existing maintenance record (`targetId` = recordId) */
    MAINTENANCE_RECEIPT,
}

/** A file waiting on the device; `uploadedKey` is its photo-bucket key once it's uploaded */
@Serializable
data class QueuedFile(val path: String, val contentType: String, val name: String, val uploadedKey: String? = null)

/**
 * Something entered on the device and not yet confirmed by the API (#38). `id` doubles as the
 * Idempotency-Key for creates, so retries and restarts never record anything twice.
 *
 * Its files (photos, documents) are uploaded first, via presigned URLs; each key is saved so a
 * retry doesn't upload that file again. Then the record is created or updated with the keys.
 * The local files are deleted once the operation is done.
 */
@Entity(tableName = "pending_ops")
data class PendingOp(
    @PrimaryKey val id: String,
    val kind: OpKind,
    val vehicleId: String,
    val body: String = "",
    val createdAt: Long,
    val targetId: String? = null,
    val files: List<QueuedFile> = emptyList(),
    val attempts: Int = 0,
    /** Set when the API rejected it for good; the entry stays until the user discards it */
    val failure: String? = null,
)

/** Files are stored as a JSON list */
object QueuedFiles {
    // The type is spelled out because Room reads this class before the serializers are generated
    private val serializer: KSerializer<List<QueuedFile>> = ListSerializer(QueuedFile.serializer())

    @TypeConverter
    fun toJson(files: List<QueuedFile>): String = ApiClient.json.encodeToString(serializer, files)

    @TypeConverter
    fun fromJson(json: String): List<QueuedFile> = ApiClient.json.decodeFromString(serializer, json)
}

@Dao
interface PendingOpDao {
    @Insert
    suspend fun insert(op: PendingOp)

    @Query("SELECT * FROM pending_ops WHERE vehicleId = :vehicleId ORDER BY createdAt DESC")
    fun observe(vehicleId: String): Flow<List<PendingOp>>

    @Query("SELECT * FROM pending_ops WHERE failure IS NULL ORDER BY createdAt")
    suspend fun unsent(): List<PendingOp>

    @Query("SELECT * FROM pending_ops WHERE id = :id")
    suspend fun get(id: String): PendingOp?

    @Query("UPDATE pending_ops SET attempts = attempts + 1 WHERE id = :id")
    suspend fun countAttempt(id: String)

    @Query("UPDATE pending_ops SET files = :files WHERE id = :id")
    suspend fun setFiles(id: String, files: List<QueuedFile>)

    @Query("UPDATE pending_ops SET failure = :failure WHERE id = :id")
    suspend fun markFailed(id: String, failure: String)

    @Query("DELETE FROM pending_ops WHERE id = :id")
    suspend fun delete(id: String)

    @Query("SELECT * FROM pending_ops")
    suspend fun all(): List<PendingOp>

    @Query("DELETE FROM pending_ops")
    suspend fun deleteAll()
}

@Database(entities = [PendingOp::class], version = 3, exportSchema = true)
@TypeConverters(QueuedFiles::class)
abstract class AppDatabase : RoomDatabase() {
    abstract fun pendingOps(): PendingOpDao

    companion object {
        /** v1 queued only fill-ups (pending_fillups); keep anything still waiting to be sent */
        val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """CREATE TABLE IF NOT EXISTS `pending_ops` (`id` TEXT NOT NULL, `kind` TEXT NOT NULL, `vehicleId` TEXT NOT NULL,
                       `body` TEXT NOT NULL, `createdAt` INTEGER NOT NULL, `targetId` TEXT, `attachmentPath` TEXT, `attachmentType` TEXT,
                       `attachmentName` TEXT, `uploadedKey` TEXT, `attempts` INTEGER NOT NULL, `failure` TEXT, PRIMARY KEY(`id`))""",
                )
                db.execSQL(
                    """INSERT INTO pending_ops (id, kind, vehicleId, body, createdAt, attempts, failure)
                       SELECT id, 'FILLUP_CREATE', vehicleId, body, createdAt, attempts, failure FROM pending_fillups""",
                )
                db.execSQL("DROP TABLE pending_fillups")
            }
        }

        /** v2 had columns for one attachment; v3 has a list. The JSON is written here because SQLite's JSON functions need Android 14. */
        val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """CREATE TABLE `pending_ops_new` (`id` TEXT NOT NULL, `kind` TEXT NOT NULL, `vehicleId` TEXT NOT NULL, `body` TEXT NOT NULL,
                       `createdAt` INTEGER NOT NULL, `targetId` TEXT, `files` TEXT NOT NULL, `attempts` INTEGER NOT NULL, `failure` TEXT, PRIMARY KEY(`id`))""",
                )
                db.execSQL(
                    """INSERT INTO pending_ops_new (id, kind, vehicleId, body, createdAt, targetId, files, attempts, failure)
                       SELECT id, kind, vehicleId, body, createdAt, targetId, '[]', attempts, failure FROM pending_ops""",
                )
                db.query("SELECT id, attachmentPath, attachmentType, attachmentName, uploadedKey FROM pending_ops WHERE attachmentPath IS NOT NULL").use { row ->
                    while (row.moveToNext()) {
                        val file = QueuedFile(row.getString(1), row.getString(2), row.getString(3), if (row.isNull(4)) null else row.getString(4))
                        db.execSQL("UPDATE pending_ops_new SET files = ? WHERE id = ?", arrayOf<Any?>(QueuedFiles.toJson(listOf(file)), row.getString(0)))
                    }
                }
                db.execSQL("DROP TABLE pending_ops")
                db.execSQL("ALTER TABLE pending_ops_new RENAME TO pending_ops")
            }
        }

        fun create(context: Context): AppDatabase =
            Room.databaseBuilder(context.applicationContext, AppDatabase::class.java, "pawsitivemileage.db")
                .addMigrations(MIGRATION_1_2, MIGRATION_2_3)
                .build()
    }
}
