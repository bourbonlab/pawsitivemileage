package app.pawsitivemileage

import app.pawsitivemileage.api.ApiClient
import app.pawsitivemileage.data.Attachment
import app.pawsitivemileage.data.ExportKind
import app.pawsitivemileage.data.GarageVehicle
import app.pawsitivemileage.data.ImportType
import app.pawsitivemileage.data.Outbox
import app.pawsitivemileage.data.Records
import app.pawsitivemileage.data.SnapshotCache
import app.pawsitivemileage.data.Transfers
import app.pawsitivemileage.data.Uploader
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class TransfersTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var server: MockWebServer
    private lateinit var api: FakeApi
    private lateinit var client: ApiClient
    private lateinit var transfers: Transfers
    private val vehicle = GarageVehicle(VID, "Dad's Truck", "2016 Nissan Xterra")

    @Before
    fun setUp() {
        server = MockWebServer().apply { start() }
        api = FakeApi(server)
        client = ApiClient(server.url("/").toString(), "1.0.0", accessToken = { "t" })
        transfers = Transfers({ client }, Uploader({ client }), Outbox(tmp.root.resolve("shared")))
    }

    @After
    fun tearDown() = server.shutdown()

    @Test
    fun `an export downloads under the vehicle's name, without the sign-in token, and replaces the last one`() = runTest {
        api.on("GET /v1/vehicles/$VID/export/fillups", ok(200, """{"downloadUrl":"${server.url("/s3/file")}","recordCount":2}"""))
        api.on("GET /s3/file", MockResponse().setBody("a,b\n1,2\n"))
        transfers.export(vehicle, ExportKind.FILLUPS, null, null)
        val out = transfers.export(vehicle, ExportKind.FILLUPS, "2026-01-01", null)
        assertEquals("dad-s-truck-fillups.csv", out.file.name)
        assertEquals(2, out.records)
        assertEquals("a,b\n1,2\n", out.file.readText())
        assertEquals(1, out.file.parentFile!!.list()!!.size)
        val asked = api.calls("GET /v1/vehicles/$VID/export/fillups").last().first
        assertEquals("startDate=2026-01-01", asked.path!!.substringAfter('?'))
        assertNotNull(asked.getHeader("Authorization"))
        assertNull(api.calls("GET /s3/file").last().first.getHeader("Authorization"))
    }

    @Test
    fun `an import uploads the CSV, then imports it as the chosen type`() = runTest {
        api.on("POST /v1/upload/presign", ok(200, """{"url":"${server.url("/s3/upload")}","key":"owner/$VID/csv-import/K1-f.csv","expiresIn":300}"""))
        api.on("PUT /s3/upload", MockResponse().setResponseCode(200))
        api.on("POST /v1/vehicles/$VID/import/fuelups", ok(200, """{"totalRows":3,"imported":1,"skipped":1,"duplicates":1,"errors":["Row 2: bad date"]}"""))
        val csv = tmp.newFile("f.csv").apply { writeText("Date,Gallons\n") }
        val result = transfers.importCsv(VID, ImportType.FUELUPS, Attachment(csv.absolutePath, "text/csv", "f.csv"))
        assertEquals(1, result.imported)
        assertEquals("csv-import", ApiClient.json.parseToJsonElement(api.calls("POST /v1/upload/presign").single().second).jsonObject["uploadType"]!!.jsonPrimitive.content)
        assertTrue(api.calls("POST /v1/vehicles/$VID/import/fuelups").single().second.contains("owner/$VID/csv-import/K1-f.csv"))
    }

    @Test
    fun `lists load whole, open other screens, follow edits, and are there offline until sign-out`() = runTest {
        val records = Records({ client }, SnapshotCache(tmp.root.resolve("snapshots")))
        api.on("GET /v1/vehicles/$VID/fillups", ok(200, "[${fillupJson(FID, "2026-10-21")}]"))
        assertNull(records.loadedFillups(VID))
        records.fillups(VID)
        assertEquals("order=desc", api.calls("GET /v1/vehicles/$VID/fillups").single().first.path!!.substringAfter('?'))
        val current = records.fillup(FID)!!
        api.on("PUT /v1/vehicles/$VID/fillups/$FID", ok(200, fillupJson(FID, "2026-10-20")))
        records.updateFillup(current, app.pawsitivemileage.ui.FillupForm.of(current).toUpdate(emptyList()).getOrThrow())
        assertEquals("2026-10-20", records.fillup(FID)!!.date)
        api.on("DELETE /v1/vehicles/$VID/fillups/$FID", ok(200, """{"deleted":true}"""))
        records.deleteFillup(current)
        assertNull(records.fillup(FID))
        server.shutdown()
        assertEquals(FID, records.fillups(VID).value.single().fillupId)
        assertNotNull(records.fillups(VID).offlineSince)
        records.clear()
        assertNull(records.loadedFillups(VID))
    }
}
