![Meshy Decompiler · conversione da .meshy a .stl](cover.jpg)

# Meshy Decompiler

Convertitore da riga di comando per modelli 3D statici da `.meshy` v1 a STL binario. La conversione avviene in locale.

## Installazione

Serve Node.js 24 con npm. Scarica o clona il repository, poi esegui:

```sh
npm ci
```

## Conversione

```sh
node decoder.mjs "modello.meshy" "modello.stl"
```

Il secondo percorso è facoltativo. Se lo ometti, lo STL viene generato accanto al file di origine con lo stesso nome di base. Se il file di destinazione esiste già, scegli un altro nome.

## Come funziona

1. Riconosce il contenitore `MESHY.AI` v1, verifica il prefisso con AES-256-GCM e ricostruisce il GLB.
2. Usa glTF Transform e Meshoptimizer per leggere la scena e decomprimere vertici e indici.
3. Applica le trasformazioni della scena e converte le coordinate da metri a millimetri, portando l'asse verticale da Y a Z. Poi calcola le normali delle facce e scrive lo STL binario.

Lo STL contiene la geometria triangolare. Materiali, texture e animazioni restano nel formato di origine. Le mesh con skin o morph target sono fuori dall'ambito del convertitore. La conversione conserva le facce originali, comprese eventuali facce ad area zero.

Il formato del contenitore è documentato nelle [note tecniche di meshy2glb](https://github.com/Amal-David/meshy2glb/blob/main/NOTES.md).
