package app.pawsitivemileage.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import app.pawsitivemileage.BuildConfig
import coil3.compose.AsyncImage
import coil3.network.NetworkHeaders
import coil3.network.httpHeaders
import coil3.request.ImageRequest
import kotlin.math.PI
import kotlin.math.asinh
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.tan

/** A position on the Web Mercator square, both 0–1 (x east from 180°W, y south from 85°N) */
data class WorldPoint(val x: Double, val y: Double) {
    companion object {
        fun of(lat: Double, lng: Double): WorldPoint =
            WorldPoint((lng + 180) / 360, (1 - asinh(tan(lat.coerceIn(-85.05, 85.05) * PI / 180)) / PI) / 2)
    }
}

/** Where the map looks: the point in the middle, and the zoom (each whole step doubles the scale) */
data class MapView(val center: WorldPoint, val zoom: Double) {
    companion object {
        const val MIN_ZOOM = 2.0
        const val MAX_ZOOM = 18.0

        /** Shows every point with some margin, no closer than street level; sizes are in dp */
        fun fitting(points: List<WorldPoint>, widthDp: Double, heightDp: Double): MapView {
            val minX = points.minOf { it.x }; val maxX = points.maxOf { it.x }
            val minY = points.minOf { it.y }; val maxY = points.maxOf { it.y }
            fun zoomFor(span: Double, size: Double) = if (span <= 0) MAX_ZOOM else ln((size * 0.75).coerceAtLeast(1.0) / (span * TILE_DP)) / ln(2.0)
            val zoom = minOf(zoomFor(maxX - minX, widthDp), zoomFor(maxY - minY, heightDp), 14.0).coerceAtLeast(MIN_ZOOM)
            return MapView(WorldPoint((minX + maxX) / 2, (minY + maxY) / 2), zoom)
        }
    }
}

const val TILE_DP = 256.0

data class MapPin(val lat: Double, val lng: Double, val label: String)

/**
 * An OpenStreetMap map with pins. `interactive` allows panning, zooming and choosing a pin.
 * Tiles are cached by Coil, and requests name the app, as OpenStreetMap's tile policy asks.
 */
@Composable
fun TileMap(pins: List<MapPin>, modifier: Modifier = Modifier, interactive: Boolean = true, selected: Int? = null, onSelect: (Int) -> Unit = {}) {
    val context = LocalContext.current
    val density = LocalDensity.current
    BoxWithConstraints(modifier.clipToBounds().background(Color(0xFFDDDDDD))) {
        val widthDp = maxWidth.value.toDouble()
        val heightDp = maxHeight.value.toDouble()
        val points = remember(pins) { pins.map { WorldPoint.of(it.lat, it.lng) } }
        var view by remember(pins) { mutableStateOf(MapView.fitting(points, widthDp, heightDp)) }

        fun zoomTo(zoom: Double) { view = view.copy(zoom = zoom.coerceIn(MapView.MIN_ZOOM, MapView.MAX_ZOOM)) }
        val widthPx = with(density) { maxWidth.toPx() }
        val heightPx = with(density) { maxHeight.toPx() }
        // Pixels across the whole world at this zoom
        val world = with(density) { TILE_DP.dp.toPx() } * 2.0.pow(view.zoom)
        fun screen(p: WorldPoint) = IntOffset(((p.x - view.center.x) * world + widthPx / 2).roundToInt(), ((p.y - view.center.y) * world + heightPx / 2).roundToInt())

        val gestures = if (!interactive) Modifier else Modifier.pointerInput(pins) {
            detectTransformGestures { centroid, pan, zoom, _ ->
                val before = TILE_DP.dp.toPx() * 2.0.pow(view.zoom)
                val newZoom = (view.zoom + ln(zoom.toDouble()) / ln(2.0)).coerceIn(MapView.MIN_ZOOM, MapView.MAX_ZOOM)
                val after = TILE_DP.dp.toPx() * 2.0.pow(newZoom)
                // Keep what's under the fingers under the fingers
                val fx = centroid.x - size.width / 2.0
                val fy = centroid.y - size.height / 2.0
                view = MapView(
                    WorldPoint(
                        (view.center.x + (fx - pan.x) / before - fx / after).coerceIn(0.0, 1.0),
                        (view.center.y + (fy - pan.y) / before - fy / after).coerceIn(0.0, 1.0),
                    ),
                    newZoom,
                )
            }
        }

        val tileZoom = view.zoom.roundToInt()
        val tiles = 1 shl tileZoom
        val tilePx = world / tiles
        val left = view.center.x * world - widthPx / 2
        val top = view.center.y * world - heightPx / 2
        androidx.compose.foundation.layout.Box(Modifier.matchParentSize().then(gestures)) {
            for (ty in floor(top / tilePx).toInt()..floor((top + heightPx) / tilePx).toInt()) {
                if (ty !in 0 until tiles) continue
                for (tx in floor(left / tilePx).toInt()..floor((left + widthPx) / tilePx).toInt()) {
                    val url = "https://tile.openstreetmap.org/$tileZoom/${tx.mod(tiles)}/$ty.png"
                    key(tx, ty, tileZoom) {
                        val request = remember(url) {
                            ImageRequest.Builder(context).data(url)
                                .httpHeaders(NetworkHeaders.Builder().set("User-Agent", "${BuildConfig.APPLICATION_ID}/${BuildConfig.VERSION_NAME} (+${BuildConfig.SITE_URL})").build())
                                .build()
                        }
                        val x = (tx * tilePx - left).roundToInt()
                        val y = (ty * tilePx - top).roundToInt()
                        // Sized to the next tile's edge, so rounding leaves no gaps
                        val w = ((tx + 1) * tilePx - left).roundToInt() - x
                        val h = ((ty + 1) * tilePx - top).roundToInt() - y
                        // Unbounded, because a tile can be larger than a small map
                        AsyncImage(request, null, contentScale = ContentScale.FillBounds, modifier = Modifier.offset { IntOffset(x, y) }.wrapContentSize(Alignment.TopStart, unbounded = true).size(with(density) { w.toDp() }, with(density) { h.toDp() }))
                    }
                }
            }
        }
        // The chosen pin is drawn last, above any it overlaps
        pins.indices.sortedBy { it == selected }.forEach { i ->
            key(i) {
                val at = screen(points[i])
                val touch = with(density) { 40.dp.roundToPx() }
                androidx.compose.foundation.layout.Box(
                    Modifier.offset { IntOffset(at.x - touch / 2, at.y - touch / 2) }.size(40.dp)
                        .then(if (interactive) Modifier.clickable { onSelect(i) } else Modifier)
                        .semantics { contentDescription = pins[i].label },
                    contentAlignment = Alignment.Center,
                ) {
                    val dot = if (i == selected) 24.dp else 18.dp
                    androidx.compose.foundation.layout.Box(Modifier.size(dot).background(Color.White, CircleShape).padding(3.dp).background(if (i == selected) Color(0xFF7A3E12) else Color(0xFFC7773F), CircleShape))
                }
            }
        }
        if (interactive) {
            Column(Modifier.align(Alignment.TopEnd).padding(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                FilledTonalButton(onClick = { zoomTo(view.zoom + 1) }, modifier = Modifier.semantics { contentDescription = "Zoom in" }) { Text("+") }
                FilledTonalButton(onClick = { zoomTo(view.zoom - 1) }, modifier = Modifier.semantics { contentDescription = "Zoom out" }) { Text("−") }
            }
        }
        Text(
            "© OpenStreetMap contributors",
            style = MaterialTheme.typography.labelSmall,
            color = Color(0xFF1F1F1F),
            modifier = Modifier.align(Alignment.BottomEnd).background(Color.White.copy(alpha = 0.8f))
                .clickable { context.open("https://www.openstreetmap.org/copyright") }.padding(horizontal = 6.dp, vertical = 2.dp),
        )
    }
}
