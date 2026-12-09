package live.laplace.eidolon.udp

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class EidolonUdpModule : Module() {
  private val sockets = ConcurrentHashMap<Int, LoopbackSocket>()
  private val lastId = AtomicInteger()

  // DatagramSocket.send blocks, so it stays off the JS thread. The thread ends when idle: nothing
  // has to shut it down when the module is destroyed.
  private val sender = ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, LinkedBlockingQueue()) {
    Thread(it, "EidolonUdp-send").apply { isDaemon = true }
  }.apply { allowCoreThreadTimeOut(true) }

  override fun definition() = ModuleDefinition {
    Name("EidolonUdp")

    Events("datagram")

    AsyncFunction<Map<String, Int>>("open") {
      val id = lastId.incrementAndGet()
      val socket = LoopbackSocket(sender) { data ->
        sendEvent("datagram", mapOf("id" to id, "data" to data))
      }
      sockets[id] = socket
      mapOf("id" to id, "port" to socket.port)
    }

    Function("send") { id: Int, data: ByteArray ->
      sockets[id]?.send(data)
      Unit
    }

    Function("close") { id: Int ->
      sockets.remove(id)?.close()
      Unit
    }

    OnDestroy {
      sockets.values.forEach { it.close() }
      sockets.clear()
    }
  }
}
