# Boards and wiring

This file is generated (`node --import tsx tools/gen-boards-doc.ts`). The easiest way is **Devices → Add device** in the app: it
shows the same wiring as a picture, for the exact parts you choose, and makes the program for you.

## The steps, for every board

1. **Unplug the USB cable** before you connect or move a wire.
2. Connect the wires of one part: ground first, then power, then the signal wires. Compare the names printed on both ends.
3. Plug the board into the computer with a USB **data** cable. Many charging cables carry no data: the board lights up, but the computer does not see it.
4. In the setup assistant, choose the board and press **Upload**. This needs Chrome or Edge on a computer, and the app opened over https or on localhost.
   Firefox, Safari and phones cannot reach USB boards. There, download the ready project in the assistant and upload it with the Arduino IDE.
5. The last step of the assistant waits for the first readings and tells you what is missing if they do not come.

The Wi-Fi must be 2.4 GHz. These boards cannot see 5 GHz networks.

## ESP32 DevKit V1 (30 pins)

The common ESP32 board. Plenty of pins for every sensor here. Start with this one if you are unsure.

- **USB:** Micro-USB or USB-C data cable. The chip next to the plug is a CP2102 or CH340; Windows installs CP2102 by itself, some CH340 boards need the CH340 driver.
- **Power:** The USB cable is enough. VIN gives 5 V from USB for parts that need it. The 3V3 pin can feed about 300 mA of sensors.
- **If the upload does not start:** Hold the BOOT button, click Upload, and let go when writing starts.
- **Name in the Arduino IDE:** `esp32:esp32:esp32`

### Wiring, one part at a time

These are the pins the assistant suggests when the part is alone on the board. With several parts it picks others where needed.

| Part | Wires (part → board) |
|---|---|
| DHT22 temperature and humidity | GND (−) → **GND**<br>VCC (+) → **3V3**<br>DATA (OUT) → **D15** |
| DS18B20 temperature probe | GND (black) → **GND**<br>VCC (red) → **3V3**<br>DATA (yellow) → **D13** |
| PIR motion sensor (HC-SR501) | GND → **GND**<br>VCC → **VIN**<br>OUT → **D27** |
| Door contact (reed switch) | Second wire → **GND**<br>First wire → **D14** |
| MQ-2 gas and smoke sensor | GND → **GND**<br>VCC → **VIN**<br>AO → **D34** |
| Water leak probe | GND → **GND**<br>VCC → **3V3**<br>DO → **D33** |
| MPU-6050 vibration sensor | GND → **GND**<br>VCC → **3V3**<br>SDA → **D21**<br>SCL → **D22** |
| RC522 badge reader | GND → **GND**<br>3.3V → **3V3**<br>SDA (SS) → **D5**<br>SCK → **D18**<br>MOSI → **D23**<br>MISO → **D19**<br>RST → **D4** |
| Relay module | GND → **GND**<br>VCC → **VIN**<br>IN → **D26** |
| Indicator LED | Short leg → **GND**<br>Long leg (through 220 Ω) → **D25** |
| Buzzer (active) | − leg → **GND**<br>+ leg → **D32** |

### Pins to be careful with

| Pin | Why |
|---|---|
| D2 | Has the blue LED on it and is read when the board starts. |
| D5 | Read when the board starts. Fine for most parts. |
| D15 | Read when the board starts. Fine for most parts. |

Leave these free:

| Pin | Why |
|---|---|
| GPIO 0 | BOOT button |
| TX0 | USB serial |
| RX0 | USB serial |
| D12 | A part that pulls this pin up stops the board from starting |

## ESP32-S3 DevKitC-1

A newer, faster ESP32 with two USB sockets.

- **USB:** Use the socket marked UART (not the one marked USB), so the messages of the board can be read too.
- **Power:** The USB cable is enough. The 5V pin gives 5 V from USB.
- **If the upload does not start:** Hold BOOT, press and release RST, let go of BOOT, then click Upload. Press RST once when it is done.
- **Name in the Arduino IDE:** `esp32:esp32:esp32s3`

### Wiring, one part at a time

These are the pins the assistant suggests when the part is alone on the board. With several parts it picks others where needed.

| Part | Wires (part → board) |
|---|---|
| DHT22 temperature and humidity | GND (−) → **GND**<br>VCC (+) → **3V3**<br>DATA (OUT) → **GPIO 11** |
| DS18B20 temperature probe | GND (black) → **GND**<br>VCC (red) → **3V3**<br>DATA (yellow) → **GPIO 11** |
| PIR motion sensor (HC-SR501) | GND → **GND**<br>VCC → **5V**<br>OUT → **GPIO 11** |
| Door contact (reed switch) | Second wire → **GND**<br>First wire → **GPIO 11** |
| MQ-2 gas and smoke sensor | GND → **GND**<br>VCC → **5V**<br>AO → **GPIO 1** |
| Water leak probe | GND → **GND**<br>VCC → **3V3**<br>DO → **GPIO 11** |
| MPU-6050 vibration sensor | GND → **GND**<br>VCC → **3V3**<br>SDA → **GPIO 11**<br>SCL → **GPIO 12** |
| RC522 badge reader | GND → **GND**<br>3.3V → **3V3**<br>SDA (SS) → **GPIO 11**<br>SCK → **GPIO 12**<br>MOSI → **GPIO 13**<br>MISO → **GPIO 14**<br>RST → **GPIO 15** |
| Relay module | GND → **GND**<br>VCC → **5V**<br>IN → **GPIO 11** |
| Indicator LED | Short leg → **GND**<br>Long leg (through 220 Ω) → **GPIO 11** |
| Buzzer (active) | − leg → **GND**<br>+ leg → **GPIO 11** |

### Pins to be careful with

| Pin | Why |
|---|---|
| GPIO 3 | Read when the board starts. Fine for most parts. |
| GPIO 38 | Has the colour LED on newer versions of the board. |
| GPIO 48 | Has the colour LED on older versions of the board. |

Leave these free:

| Pin | Why |
|---|---|
| GPIO 0 | BOOT button |
| GPIO 19 | USB |
| GPIO 20 | USB |
| GPIO 35 | Used by the memory on many S3 modules |
| GPIO 36 | Used by the memory on many S3 modules |
| GPIO 37 | Used by the memory on many S3 modules |
| TX | USB serial |
| RX | USB serial |
| GPIO 45 | Read when the board starts |
| GPIO 46 | Read when the board starts |

## ESP32-C3 DevKitM-1

Small and cheap, with fewer pins: good for one to four parts.

- **USB:** Micro-USB data cable.
- **Power:** The USB cable is enough. The 5V pin gives 5 V from USB.
- **If the upload does not start:** Hold BOOT, press and release RST, let go of BOOT, then click Upload.
- **Name in the Arduino IDE:** `esp32:esp32:esp32c3`

### Wiring, one part at a time

These are the pins the assistant suggests when the part is alone on the board. With several parts it picks others where needed.

| Part | Wires (part → board) |
|---|---|
| DHT22 temperature and humidity | GND (−) → **GND**<br>VCC (+) → **3V3**<br>DATA (OUT) → **GPIO 5** |
| DS18B20 temperature probe | GND (black) → **GND**<br>VCC (red) → **3V3**<br>DATA (yellow) → **GPIO 5** |
| PIR motion sensor (HC-SR501) | GND → **GND**<br>VCC → **5V**<br>OUT → **GPIO 5** |
| Door contact (reed switch) | Second wire → **GND**<br>First wire → **GPIO 5** |
| MQ-2 gas and smoke sensor | GND → **GND**<br>VCC → **5V**<br>AO → **GPIO 0** |
| Water leak probe | GND → **GND**<br>VCC → **3V3**<br>DO → **GPIO 5** |
| MPU-6050 vibration sensor | GND → **GND**<br>VCC → **3V3**<br>SDA → **GPIO 5**<br>SCL → **GPIO 6** |
| RC522 badge reader | GND → **GND**<br>3.3V → **3V3**<br>SDA (SS) → **GPIO 5**<br>SCK → **GPIO 6**<br>MOSI → **GPIO 7**<br>MISO → **GPIO 10**<br>RST → **GPIO 0** |
| Relay module | GND → **GND**<br>VCC → **5V**<br>IN → **GPIO 5** |
| Indicator LED | Short leg → **GND**<br>Long leg (through 220 Ω) → **GPIO 5** |
| Buzzer (active) | − leg → **GND**<br>+ leg → **GPIO 5** |

### Pins to be careful with

| Pin | Why |
|---|---|
| GPIO 2 | Read when the board starts. Fine for most parts. |
| GPIO 18 | Also the built-in USB of the chip. |
| GPIO 19 | Also the built-in USB of the chip. |

Leave these free:

| Pin | Why |
|---|---|
| GPIO 8 | Colour LED, and read when the board starts |
| GPIO 9 | BOOT button |
| RX | USB serial |
| TX | USB serial |

## NodeMCU (ESP8266)

The classic ESP8266 board. One analog input and about eight free pins.

- **USB:** Micro-USB data cable. The chip is a CP2102 or CH340; some CH340 boards need the CH340 driver.
- **Power:** The USB cable is enough. VIN gives 5 V from USB on most NodeMCU boards (on some it is called VU).
- **If the upload does not start:** Hold FLASH, press and release RST, let go of FLASH, then click Upload.
- **Name in the Arduino IDE:** `esp8266:esp8266:nodemcuv2:eesz=4M2M`

### Wiring, one part at a time

These are the pins the assistant suggests when the part is alone on the board. With several parts it picks others where needed.

| Part | Wires (part → board) |
|---|---|
| DHT22 temperature and humidity | GND (−) → **GND**<br>VCC (+) → **3V3**<br>DATA (OUT) → **D2** |
| DS18B20 temperature probe | GND (black) → **GND**<br>VCC (red) → **3V3**<br>DATA (yellow) → **D2** |
| PIR motion sensor (HC-SR501) | GND → **GND**<br>VCC → **VIN**<br>OUT → **D2** |
| Door contact (reed switch) | Second wire → **GND**<br>First wire → **D2** |
| MQ-2 gas and smoke sensor | GND → **GND**<br>VCC → **VIN**<br>AO → **A0** |
| Water leak probe | GND → **GND**<br>VCC → **3V3**<br>DO → **D2** |
| MPU-6050 vibration sensor | GND → **GND**<br>VCC → **3V3**<br>SDA → **D2**<br>SCL → **D1** |
| RC522 badge reader | GND → **GND**<br>3.3V → **3V3**<br>SDA (SS) → **D8**<br>SCK → **D5**<br>MOSI → **D7**<br>MISO → **D6**<br>RST → **D0** |
| Relay module | GND → **GND**<br>VCC → **VIN**<br>IN → **D2** |
| Indicator LED | Short leg → **GND**<br>Long leg (through 220 Ω) → **D0** |
| Buzzer (active) | − leg → **GND**<br>+ leg → **D2** |

### Pins to be careful with

| Pin | Why |
|---|---|
| D3 | The FLASH button. The board does not start while a part pulls it to GND. |
| D4 | Has the blue LED on it. The board does not start while a part pulls it to GND. |
| D8 | The board does not start while a part pulls it up. |
| D0 | No built-in pull-up. |

Leave these free:

| Pin | Why |
|---|---|
| TX | USB serial |
| RX | USB serial |

## Wemos D1 mini (ESP8266)

A very small ESP8266 board with the same chip as the NodeMCU.

- **USB:** Micro-USB or USB-C data cable. The chip is a CH340; some computers need the CH340 driver.
- **Power:** The USB cable is enough. The 5V pin gives 5 V from USB.
- **If the upload does not start:** Unplug the board, connect D3 to GND, plug it in, click Upload, then remove that wire.
- **Name in the Arduino IDE:** `esp8266:esp8266:d1_mini:eesz=4M2M`

### Wiring, one part at a time

These are the pins the assistant suggests when the part is alone on the board. With several parts it picks others where needed.

| Part | Wires (part → board) |
|---|---|
| DHT22 temperature and humidity | GND (−) → **GND**<br>VCC (+) → **3V3**<br>DATA (OUT) → **D2** |
| DS18B20 temperature probe | GND (black) → **GND**<br>VCC (red) → **3V3**<br>DATA (yellow) → **D2** |
| PIR motion sensor (HC-SR501) | GND → **GND**<br>VCC → **5V**<br>OUT → **D2** |
| Door contact (reed switch) | Second wire → **GND**<br>First wire → **D2** |
| MQ-2 gas and smoke sensor | GND → **GND**<br>VCC → **5V**<br>AO → **A0** |
| Water leak probe | GND → **GND**<br>VCC → **3V3**<br>DO → **D2** |
| MPU-6050 vibration sensor | GND → **GND**<br>VCC → **3V3**<br>SDA → **D2**<br>SCL → **D1** |
| RC522 badge reader | GND → **GND**<br>3.3V → **3V3**<br>SDA (SS) → **D8**<br>SCK → **D5**<br>MOSI → **D7**<br>MISO → **D6**<br>RST → **D0** |
| Relay module | GND → **GND**<br>VCC → **5V**<br>IN → **D2** |
| Indicator LED | Short leg → **GND**<br>Long leg (through 220 Ω) → **D0** |
| Buzzer (active) | − leg → **GND**<br>+ leg → **D2** |

### Pins to be careful with

| Pin | Why |
|---|---|
| D3 | The board does not start while a part pulls it to GND. |
| D4 | Has the blue LED on it. The board does not start while a part pulls it to GND. |
| D8 | The board does not start while a part pulls it up. |
| D0 | No built-in pull-up. |

Leave these free:

| Pin | Why |
|---|---|
| TX | USB serial |
| RX | USB serial |

## Parts

### DHT22 temperature and humidity

Air temperature and humidity, one reading every 2 seconds.

- A bare 4-pin DHT22 also needs a 10 kΩ resistor between DATA and 3V3. Modules with 3 pins have it already.

Common mistakes:

- VCC and GND swapped: the sensor gets hot and is damaged.
- On the bare sensor, the third pin stays unconnected.

### DS18B20 temperature probe

Waterproof temperature probe for pipes, racks or fridges.

- Put a 4.7 kΩ resistor between DATA and 3V3. It does not work without it.

Common mistakes:

- Without the resistor the reading is always −127 °C and is ignored.

### PIR motion sensor (HC-SR501)

Detects people moving. It cannot tell who.

- Give it a minute after power-on. Until then it can report motion that is not there.

Common mistakes:

- Powered from 3V3 it misses people or triggers all the time.

### Door contact (reed switch)

Knows whether a door or cabinet is open.

- The two wires can be swapped. The magnet goes on the door, the switch on the frame, less than 1 cm apart when closed.

Common mistakes:

- A "normally closed" contact works the other way round: the door shows open when it is closed.

### MQ-2 gas and smoke sensor

Raw smoke and gas level. Not a certified detector.

- It runs on 5 V, but the board only takes 3.3 V: put 10 kΩ between AO and the pin, and 20 kΩ between the pin and GND.
- It gets warm: that is normal. Readings start 30 seconds after power-on and settle over a day.

Common mistakes:

- AO straight on the pin can damage the board.
- DO is only on/off. Use AO.

### Water leak probe

Detects water on the floor or under a cooling unit.

- Turn the small screw on the module until its light goes on with a wet probe and off with a dry one.

Common mistakes:

- Use DO, not AO.

### MPU-6050 vibration sensor

Measures how much a rack or machine shakes.

- Fix it firmly to the machine: a loose sensor measures itself. The other pins stay unconnected.

Common mistakes:

- SDA and SCL swapped: the sensor is not found.

### RC522 badge reader

Reads badges, for the access log of the room.

- IRQ stays unconnected. Register each badge under Access → People.

Common mistakes:

- Connecting it to 5 V destroys it. Only 3V3.
- The pin marked SDA is the select pin here, not a data line.

### Relay module

Switches a fan, a lamp or an alarm on and off from the platform.

- Use a module, not a bare relay. If it works the wrong way round, tick "Works inverted".

Common mistakes:

- Mains voltage (230 V) is dangerous. Let an electrician do that side.

### Indicator LED

A light you can switch from the platform.

- Put a 220 Ω resistor between the pin and the long leg.

Common mistakes:

- The other way round it stays dark, but nothing breaks.

### Buzzer (active)

Makes a sound when switched on from the platform.

- "Active" buzzers make a sound by themselves when powered.

Common mistakes:

- A passive buzzer only clicks.

## Boards that do not work

- **Arduino Uno R3, Nano, Mega.** They have no Wi-Fi, so they cannot reach the platform by themselves. Use an ESP8266 or ESP32 board instead: it is programmed the same way and costs less than a Wi-Fi shield.
- **Arduino Uno R4 WiFi, Nano 33 IoT.** They have Wi-Fi but need a different firmware, which is not available here yet.

## When it does not work

| What you see | What to do |
|---|---|
| The board is not in the list | Try another USB cable, then another socket. On Windows, install the driver of the chip next to the plug (CP210x or CH340). |
| "The port is busy" | Close the Arduino IDE's serial monitor and other programs that use the board. |
| The upload does not start | Put the board in upload mode by hand (see the board above) and press Upload again. |
| Uploaded, but no sign of life | Read the messages of the board in the last step. "Wi-Fi" there means a wrong name or password, or a 5 GHz network. |
| Online, but a reading is missing | Check the signal wire of that part, and the resistor when the part needs one. |
| Messages are refused | The key was replaced after the upload. Upload again from the assistant. |
