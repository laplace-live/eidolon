package live.laplace.eidolon.udp

import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.concurrent.Executor
import kotlin.concurrent.thread

/** A UDP socket on 127.0.0.1 that replies to whoever last sent it a datagram. */
internal class LoopbackSocket(
  private val sender: Executor,
  private val onDatagram: (ByteArray) -> Unit
) {
  private val socket = DatagramSocket(0, LOOPBACK)

  val port: Int = socket.localPort

  @Volatile
  private var peer: InetSocketAddress? = null

  init {
    thread(isDaemon = true, name = "EidolonUdp-$port") { receive() }
  }

  private fun receive() {
    val buffer = ByteArray(BUFFER_SIZE)
    val packet = DatagramPacket(buffer, buffer.size)
    while (true) {
      try {
        // receive() leaves the packet at its datagram's length, which by contract is also the
        // room for the next one.
        packet.length = buffer.size
        socket.receive(packet)
      } catch (e: IOException) {
        // An unconnected UDP socket fails only once it is closed.
        break
      }
      val from = peer
      if (from == null || from.port != packet.port || from.address != packet.address) {
        peer = InetSocketAddress(packet.address, packet.port)
      }
      // The event is converted on the JS thread later, so it can't share the receive buffer.
      onDatagram(buffer.copyOf(packet.length))
    }
    socket.close()
  }

  fun send(data: ByteArray) {
    val to = peer ?: return
    sender.execute {
      try {
        socket.send(DatagramPacket(data, data.size, to))
      } catch (e: IOException) {
        // Closed since it was queued: the datagram is lost, as UDP may.
      }
    }
  }

  fun close() {
    socket.close()
  }

  private companion object {
    /** Above any datagram WebRTC sends: it keeps to a 1500-byte MTU. */
    const val BUFFER_SIZE = 2048

    val LOOPBACK: InetAddress = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))
  }
}
