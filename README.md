# WE ANIME

Proyecto de una plataforma de catálogo de anime en español, con diseño oscuro futurista en negro, azul y violeta. La prioridad es construir y probar la web antes de convertirla en una APK para Android.

## Publicación

- Web de producción: https://we-anime.pages.dev/
- Alojamiento: Cloudflare Pages.
- Repositorio: https://github.com/wandermorales20-spec/WE-ANIME.
- Rama de producción: `main`.
- La integración automática se está verificando con cambios en esta rama.

## Estado actual

La primera versión ampliada está en `index.html` y no necesita instalar librerías ni ejecutar un proceso de compilación.

Incluye:
- Diseño adaptable a móviles y pantallas grandes.
- Catálogo de demostración con búsqueda y filtros por género.
- Fichas con sinopsis y datos básicos.
- Lista de favoritos guardada localmente en el navegador.
- Secciones preparadas para «Continuar viendo», funciones del proyecto y soporte.

## Funciones previstas

- Registro, inicio y cierre de sesión.
- Perfiles de usuario.
- Catálogo real con temporadas y episodios.
- Reproductor, pantalla completa y reanudación del progreso.
- Panel administrativo protegido en el servidor para crear/editar anime, añadir episodios y miniaturas, y ocultar/publicar títulos.
- Área de soporte con instrucciones para reportar el anime, episodio y dispositivo.
- Pruebas de la web antes de empaquetar la APK Android.

Estas funciones están planificadas, pero no deben considerarse operativas hasta que se implemente y pruebe el servidor correspondiente.

## Privacidad, legalidad y costes

- Publicar únicamente vídeos, imágenes y materiales cuya distribución esté autorizada.
- No guardar contraseñas ni simular autenticación en el navegador. Las cuentas requieren autenticación segura del lado del servidor.
- No exponer el panel administrativo mediante una simple condición visual: los permisos deben comprobarse en el servidor.
- Elegir almacenamiento y backend después de revisar límites del plan gratuito, límites de transferencia y posibles cargos. No añadir servicios que exijan tarjeta o puedan generar cobros sin consentimiento.
- No integrar anuncios intrusivos ni anuncios durante los episodios.

## Probar

Abre `index.html` en un navegador moderno. Para publicar la web, configura un alojamiento estático que sirva el contenido de este repositorio. La APK se preparará más adelante, una vez publicada y probada la web.
