# Catálogo **Brújula** para las bibliotecas de Puerto Claro

La red municipal unificará los catálogos de **12 bibliotecas** y dos bibliomóviles sin interrumpir los préstamos. Cada sede conservará su mesa de atención y el lector podrá retirar una reserva con el carné que ya tiene.

## Fase 1 — Censo del fondo

### Reconciliación de ejemplares

1. Exportar el inventario de cada sede con su identificador local y la fecha de la última circulación.
2. Unir las fichas por `isbn_normalizado` y enviar los empates a [la mesa de catalogación](https://example.org/catalogacion).
3. Dejar los ejemplares sin código de barras en una cola de revisión por sede.

### Matriz de sedes piloto

| Sede | Sistema de origen | Ventana de carga |
| --- | :--- | ---: |
| **Caleta Azul** | Catálogo local | Martes 07:00 |
| Biblioteca Los Boldos | Planilla de circulación | Jueves 08:30 |
| Bibliomóvil La Ventana | Exportación sin conexión | Viernes 10:00 |

## Fase 2 — Piloto de atención

Una semana antes del cambio, la coordinadora Elena Cárdenas acordará el inventario de partida con cada jefatura de sede. El piloto abrirá con devoluciones y consultas de stock, y reservará las primeras reservas entre sedes para el segundo día.

### Carga de prueba de Caleta Azul

```sh
brujula importar --sede caleta-azul --archivo fondo.csv --simular
```

La bibliotecaria comparará el lote simulado con **30 ejemplares elegidos al azar**. Si un identificador apunta a dos libros distintos, el lote queda detenido hasta que catalogación confirme su origen.

### Enrutamiento de reservas

- [x] Confirmar el cupo de traslados del bibliomóvil La Ventana.
- [ ] Avisar a las familias cuando un paquete salga de la sede de origen.
- [ ] Entregar a atención el procedimiento para una reserva vencida.

## Ensayo de continuidad sin cortes

El ensayo de continuidad empezará un martes antes de abrir puertas. Camila Rojas retirará una muestra de ejemplares de la estantería general y dejará las fichas de control al lado de la caja. El turno de apertura anotará la hora real de cada devolución para comparar los movimientos del catálogo con las hojas de atención al cierre.

En la sede Los Boldos se apagará la conexión del mesón durante veinte minutos. El personal seguirá escaneando carnés en el modo local y entregará el comprobante habitual. La encargada marcará los préstamos de la muestra con una tarjeta naranja que sólo se retirará después de que las devoluciones queden registradas en ambas pantallas.

El equipo de la biblioteca Gabriela Salas comprobará si las renovaciones hechas por teléfono siguen apareciendo durante la contingencia. Una persona atenderá las solicitudes reales y otra transcribirá únicamente los códigos ficticios del ejercicio. Al recuperar la conexión, ambas revisarán que las fechas de vencimiento coincidan en los comprobantes de prueba.

Durante el corte, el bibliomóvil La Ventana recorrerá los paraderos de Mirador y Los Cipreses con su copia local del catálogo. Los choferes registrarán la llegada y la salida en la bitácora que ya usan para las rutas. El equipo de atención verificará al volver que el catálogo conserva la sede de retiro aunque los movimientos hayan entrado en otro orden.

La simulación de traslados comenzará con tres cajas precintadas y un listado firmado por la coordinadora del turno. Cada sede recibirá las fichas de un envío previsto y de otro adelantado para comprobar qué avisos salen y quién los recibe. El cierre quedará en manos del último turno, que comparará los tiempos del sistema con los de la hoja de ruta.

El registro de préstamos diferidos se revisará con los comprobantes numerados de la jornada. Si se detecta una diferencia, el equipo aislará la transacción por código de ejemplar y hora de atención, guardará el duplicado como evidencia y entregará a soporte la secuencia mínima para repetir el caso. Las transacciones restantes seguirán su curso.

La mesa de ayuda usará un canal reservado para incidencias de la red. Al recibir un reporte, Tomás Albornoz anotará sede, equipo y turno, y confirmará si el operador todavía puede entregar un comprobante. Si la operación queda detenida por más de diez minutos, la encargada moverá el mesón a una de las terminales de respaldo.

Después del último recorrido, las tres sedes conciliarán los códigos de devolución con los estantes de clasificación. Las devoluciones sin coincidencia quedarán identificadas en una bandeja separada hasta el turno siguiente. El equipo comparará el total por sede antes de reabrir el catálogo al público y fijará los responsables del seguimiento.

## Fase 3 — Apertura escalonada

### Señal de apertura

El comité abrirá una sede cada dos días tras la aprobación del acta de continuidad. Inés Contreras actualizará el [calendario operativo](https://example.org/apertura) y confirmará la recepción del aviso con las coordinaciones locales.

### Reversión por sede

Si un lote no cuadra después de la conciliación, la sede volverá a la copia local del turno de apertura. El catálogo conservará la cola de operaciones pendientes para revalidarla con el registro en papel.

## Cierre — Informe del Concejo

El informe del Concejo publicará el tiempo de espera por sede, las reservas atendidas y los casos de catálogo pendientes después de las primeras cuatro semanas. El área de bibliotecas se hará cargo de los casos abiertos y devolverá al equipo de soporte los accesos del piloto.
